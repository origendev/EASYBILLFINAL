import json, random, datetime, threading, http.server, socketserver, os, functools
ROOT = '/home/claude/proj'
PORT = 8765

def serve(root=ROOT, port=PORT):
    H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=root)
    class Q(H.func):
        def log_message(self, *a): pass
    handler = functools.partial(Q, directory=root)
    socketserver.TCPServer.allow_reuse_address = True
    srv = socketserver.TCPServer(('127.0.0.1', port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv

def seed():
    random.seed(7)
    first = ['Ramachandran','Venkatasubramanian','Lakshmi','Arun','Priya','Mohammed','Suresh','Kavitha','Anbazhagan','Deepa','Thirumalai','Meenakshi','Karthikeyan','Sangeetha','Raghavendran','Fathima','Balasubramaniam','Nandhini','Gopalakrishnan','Revathi']
    last = ['Iyer','Pillai','Kumar','Rajan','Nair','Sharma','Subramanian','Devi','Krishnan','Naidu']
    customers = []
    for i in range(24):
        n = f"{first[i%len(first)]} {last[(i*3)%len(last)]}"
        customers.append({'id': f'c{i}', 'name': n, 'phone': f'98{random.randint(10000000,99999999)}',
            'email': f"{n.split()[0].lower()}.{n.split()[1].lower()}@examplemail.co.in",
            'address': f"{random.randint(1,99)}, Gandhi Road, Chennai", 'createdAt': '2026-10-01T10:00:00Z'})
    prods = ['Basmati Rice Premium 5kg Pack','Sunflower Oil 1L','Toor Dal 1kg','Filter Coffee Powder 500g','Idli Batter Fresh','Assorted Biscuits Family Pack','Mineral Water 20L Can','Tea Dust Strong 250g','Turmeric Powder 100g','Sugar 1kg','Notebook A4 200 Pages','Ball Pen Blue (Box of 10)','LED Bulb 9W','Phone Charging Cable','Delivery Service Charge']
    products = []
    for i in range(30):
        base = prods[i%len(prods)] + ('' if i < len(prods) else f' #{i}')
        products.append({'id': f'p{i}', 'name': base, 'description':'', 'barcode': f'89012{i:07d}', 'hsn': '1006',
            'unit':'pcs','price': random.choice([25,45,120,349.5,1299,2499.99]), 'costPrice': 20, 'gstRate': random.choice([0,5,12,18]),
            'stock': random.randint(0,120), 'lowStockThreshold': 10, 'trackStock': True, 'manufacturingDate':'', 'expiryDate':'2027-03-01'})
    invoices = []
    today = datetime.date(2026,12,5)
    for i in range(46):
        d = today - datetime.timedelta(days=random.randint(0,55))
        c = random.choice(customers) if i % 4 else None
        its = []
        for _ in range(random.randint(1,4)):
            p = random.choice(products); q = random.randint(1,5)
            tx = round(p['price']*q,2); g = round(tx*p['gstRate']/100,2)
            its.append({'productId':p['id'],'name':p['name'],'hsn':'1006','quantity':q,'rate':p['price'],'discount':0,'discountType':'percent','gstRate':p['gstRate'],'taxableAmount':tx,'gstAmount':g,'discountAmount':0,'amount':round(tx+g,2)})
        sub = round(sum(x['taxableAmount'] for x in its),2); gst = round(sum(x['gstAmount'] for x in its),2)
        invoices.append({'id':f'i{i}','invoiceNumber':f'INV-{1000+i}','invoiceDate':d.isoformat(),'dueDate':None,
            'customerId':c['id'] if c else '','customerName':c['name'] if c else 'Walk-in Customer',
            'paymentMethod':random.choice(['Cash','UPI','Card']),'status':'paid','items':its,'subtotal':sub,'totalDiscount':0,
            'totalTaxable':sub,'totalGst':gst,'grandTotal':round(sub+gst,2),'notes':'','terms':'','createdAt':d.isoformat()+'T10:00:00Z',
            'payments':[{'method':'cash','amount':round(sub+gst,2)}]})
    settings = {'businessName':'Sri Murugan Stores','businessPhone':'9840012345','businessEmail':'store@example.in','businessAddress':'12 Anna Salai, Chennai','gstin':'33ABCDE1234F1Z5'}
    suppliers=[{'id':f's{i}','companyName':f'Sri Lakshmi Wholesale Traders {i}','name':f'Ganesan Venkatachalam {i}','phone':f'044{random.randint(10000000,99999999)}','email':f'accounts{i}@lakshmiwholesale.example.in','gstin':'33ABCDE1234F1Z5','address':'45, Mint Street, Sowcarpet, Chennai 600079','createdAt':'2026-11-02T10:00:00Z'} for i in range(5)]
    returns=[{'id':f'r{i}','invoiceNumber':f'INV-{1000+i}','productName':'Basmati Rice Premium 5kg Pack','quantity':1,'amount':1299,'method':'cash','status':'refunded','reason':'Damaged packaging on delivery','createdAt':'2026-12-01T10:00:00Z'} for i in range(4)]
    return {'suppliers':suppliers,**({'returns':returns} if os.environ.get('SEED_RETURNS') else {}),'customers':customers,'products':products,'invoices':invoices,'settings':settings}

def init_script():
    d = seed()
    js = "try{" + "".join(f"localStorage.setItem('easybill_{k}',{json.dumps(json.dumps(v))});" for k,v in d.items()) + "}catch(e){}"
    return js

def new_page(p, width, height=800, root_url=f'http://127.0.0.1:{PORT}/index.html', mobile=True):
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width':width,'height':height}, device_scale_factor=2 if width<500 else 1, has_touch=mobile, is_mobile=mobile and width<500)
    ctx.add_init_script(init_script())
    def route(r):
        u = r.request.url
        if u.endswith('/js/supabase-config.js'):
            r.fulfill(status=200, content_type='application/javascript', body='window.EASYBILL_SUPABASE_CONFIG={url:"YOUR_URL",publishableKey:"YOUR_KEY"};')
        elif u.startswith('http://127.0.0.1'):
            r.continue_()
        else:
            r.abort()
    ctx.route('**/*', route)
    pg = ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(root_url); pg.wait_for_timeout(900)
    return b, pg, errs
