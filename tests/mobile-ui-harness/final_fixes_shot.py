import sys, json, os
sys.path.insert(0,'/home/claude/proj/tests/mobile-ui-harness')
from lib import *
from playwright.sync_api import sync_playwright
tag = sys.argv[1]
widths = [int(x) for x in sys.argv[2].split(',')]
out = f'/home/claude/shots/{tag}'; os.makedirs(out, exist_ok=True)
ROOTDIR = sys.argv[3] if len(sys.argv)>3 else '/home/claude/proj'
serve(root=ROOTDIR)
FONTCSS = ''.join("@font-face{font-family:'Inter';font-weight:%d;src:local('Inter %s'),local('Inter-%s');}"%(w,n,n) for w,n in [(300,'Light'),(400,'Regular'),(500,'Medium'),(600,'SemiBold'),(700,'Bold'),(800,'ExtraBold')])
def new_page(p, width, height=800):
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width':width,'height':height}, device_scale_factor=2 if width<500 else 1, has_touch=width<500, is_mobile=width<500)
    ctx.add_init_script(init_script())
    def route(r):
        u = r.request.url
        if u.endswith('/js/supabase-config.js'):
            r.fulfill(status=200, content_type='application/javascript', body='window.EASYBILL_SUPABASE_CONFIG={url:"YOUR_URL",publishableKey:"YOUR_KEY"};')
        elif u.startswith('http://127.0.0.1'): r.continue_()
        elif 'fonts.googleapis.com/css' in u: r.fulfill(status=200, content_type='text/css', body=FONTCSS)
        else: r.abort()
    ctx.route('**/*', route)
    pg = ctx.new_page(); errs=[]
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append('console:'+m.text) if m.type=='error' and 'ERR_FAILED' not in m.text and 'Failed to load resource' not in m.text else None)
    pg.goto(f'http://127.0.0.1:{PORT}/index.html'); pg.wait_for_timeout(900)
    return b, pg, errs
rep = {}
def ovf(pg):
    return pg.evaluate("""()=>{const d=document.documentElement;
      const m=document.querySelector('#modal-overlay.active .modal');
      let mo=null, clipped=[];
      if(m){mo={sw:m.scrollWidth,cw:m.clientWidth,l:Math.round(m.getBoundingClientRect().left),r:Math.round(m.getBoundingClientRect().right),h:Math.round(m.getBoundingClientRect().height),vh:innerHeight,vw:innerWidth};
        m.querySelectorAll('button,.btn').forEach(b=>{const r=b.getBoundingClientRect(); if(r.width&&(r.left<-1||r.right>innerWidth+1)) clipped.push(b.innerText.trim())});}
      return {page:d.scrollWidth-d.clientWidth, modal:mo, clippedButtons:clipped}}""")
with sync_playwright() as p:
    for w in widths:
        b, pg, errs = new_page(p, w, 900 if w>500 else 800)
        # 1 product add/edit
        pg.evaluate("App.navigate('products')"); pg.wait_for_timeout(600)
        pg.evaluate("Products.openModal()"); pg.wait_for_timeout(500)
        pg.screenshot(path=f'{out}/product_add_{w}.png'); rep[f'{w}/product_add']=ovf(pg)
        pg.evaluate("document.querySelector('#modal-overlay .modal').scrollTop=99999"); pg.wait_for_timeout(200)
        pg.screenshot(path=f'{out}/product_add_bottom_{w}.png')
        pg.evaluate("Products.closeModal()")
        pg.evaluate("Products.openModal('p1')"); pg.wait_for_timeout(500)
        pg.screenshot(path=f'{out}/product_edit_{w}.png'); rep[f'{w}/product_edit']=ovf(pg)
        pg.evaluate("Products.closeModal()")
        pg.evaluate("App.navigate('stocks')"); pg.wait_for_timeout(600)
        pg.evaluate("Products.openModal('p2')"); pg.wait_for_timeout(500)
        pg.screenshot(path=f'{out}/stock_edit_{w}.png'); rep[f'{w}/stock_edit']=ovf(pg)
        pg.evaluate("Products.closeModal()")
        # 3 invoice preview (portrait + landscape)
        for lay in ['professional','landscape']:
            pg.evaluate(f"""()=>{{const t=InvoiceThemes.load(); t.invoice.layout='{lay}'; InvoiceThemes.save(t);}}""")
            pg.evaluate("""()=>{const inv=Storage.get('invoices')[0]; const c=(Storage.get('customers')||[]).find(x=>x.id===inv.customerId)||null; ExportModule.showPreview(inv,c,Storage.get('settings')||{});}""")
            pg.wait_for_timeout(700)
            pg.screenshot(path=f'{out}/preview_{lay}_{w}.png'); rep[f'{w}/preview_{lay}']=ovf(pg)
            pg.evaluate("ExportModule.closePreview()")
        pg.evaluate("""()=>{const t=InvoiceThemes.load(); t.invoice.layout='professional'; InvoiceThemes.save(t);}""")
        # 4 settings
        pg.evaluate("App.navigate('settings')"); pg.wait_for_timeout(800)
        pg.screenshot(path=f'{out}/settings_{w}.png', full_page=True)
        rep[f'{w}/settings']={'page':pg.evaluate("document.documentElement.scrollWidth-document.documentElement.clientWidth")}
        pg.evaluate("document.getElementById('ebs-card').scrollIntoView()"); pg.wait_for_timeout(300)
        pg.screenshot(path=f'{out}/settings_inv_{w}.png')
        # 1 rupee
        pg.evaluate("App.navigate('dashboard')"); pg.wait_for_timeout(700)
        pg.screenshot(path=f'{out}/dash_{w}.png')
        rep[f'{w}/errors']=errs
        b.close()
json.dump(rep, open(f'{out}/report.json','w'), indent=1)
for k,v in rep.items(): print(k, json.dumps(v))
