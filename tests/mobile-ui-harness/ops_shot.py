import sys
from lib import *
from playwright.sync_api import sync_playwright
tag=sys.argv[1]; serve()
import os; os.makedirs(f'/home/claude/shots/{tag}',exist_ok=True)
with sync_playwright() as p:
    for w in (390,360):
        b,pg,e=new_page(p,w)
        pg.evaluate("App.navigate('operations')");pg.wait_for_timeout(500)
        for t in ('suppliers','returns','shifts','loyalty'):
            pg.evaluate(f"Operations.show('{t}')");pg.wait_for_timeout(400)
            ov=pg.evaluate('document.documentElement.scrollWidth-document.documentElement.clientWidth')
            print(w,t,'xoverflow',ov)
            pg.screenshot(path=f'/home/claude/shots/{tag}/ops_{t}_{w}.png',full_page=True)
        b.close()
