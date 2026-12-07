import sys, json, os
from lib import *
from playwright.sync_api import sync_playwright
tag = sys.argv[1]
widths = [int(x) for x in sys.argv[2].split(',')] if len(sys.argv)>2 else [1440,820,430,390,360]
views = ['dashboard','pos','reports','customers','products','stocks','barcode-generator','operations','assistant','settings','notifications','subscription']
out = f'/home/claude/shots/{tag}'; os.makedirs(out, exist_ok=True)
serve()
report = {}
with sync_playwright() as p:
    for w in widths:
        b, pg, errs = new_page(p, w, 900 if w>500 else 800)
        for v in views:
            pg.evaluate(f"App.navigate('{v}')"); pg.wait_for_timeout(700)
            ov = pg.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
            report[f'{w}/{v}'] = {'xoverflow': ov, 'title': pg.evaluate("document.getElementById('page-title').innerText")}
            pg.screenshot(path=f'{out}/{v}_{w}.png', full_page=(w<500 and v not in ('pos',)))
        # sidebar closed/open
        pg.evaluate("App.navigate('dashboard')"); pg.wait_for_timeout(400)
        if w <= 900:
            pg.click('#mobile-menu-toggle'); pg.wait_for_timeout(500)
            pg.screenshot(path=f'{out}/sidebar_open_{w}.png')
        report[f'{w}/errors'] = errs
        b.close()
json.dump(report, open(f'{out}/report.json','w'), indent=1)
bad = {k:v for k,v in report.items() if isinstance(v,dict) and v['xoverflow']>0}
print('pages with page-level x overflow:', bad); print('errors:', {k:v for k,v in report.items() if k.endswith('errors') and v})
