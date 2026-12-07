import sys
from lib import *
from playwright.sync_api import sync_playwright
tag=sys.argv[1]; w=int(sys.argv[2])
serve()
with sync_playwright() as p:
    b,pg,errs=new_page(p,w,900 if w>500 else 800)
    pg.evaluate("App.navigate('pos')"); pg.wait_for_timeout(600)
    pg.click('text=New bill'); pg.wait_for_timeout(700)
    pg.screenshot(path=f'/home/claude/shots/{tag}/pos_bill_{w}.png', full_page=False)
    # add two products
    cards = pg.locator('.pos-product-tile')
    print('product cards:', cards.count())
    for i in range(min(3,cards.count())):
        cards.nth(i).click(); pg.wait_for_timeout(200)
    pg.wait_for_timeout(400)
    pg.screenshot(path=f'/home/claude/shots/{tag}/pos_bill_items_{w}.png', full_page=True)
    print('xoverflow', pg.evaluate('document.documentElement.scrollWidth-document.documentElement.clientWidth'), errs)
    b.close()
