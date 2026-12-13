import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { chromium } from 'playwright'

const root = 'hub/public/hub'
const source = readFileSync(root+'/items.js','utf8')
type Item = { id:string, url:string, added:string, date:string, top?:number, deadline?:string, img?:string, logo?:string }
const ctx = {window:{NT_HUB_ITEMS:[] as Item[]}}
runInNewContext(source, ctx, {timeout:1000})
const entries = structuredClone(ctx.window.NT_HUB_ITEMS)
for (const key of ['id','url'] as const) assert.equal(new Set(entries.map(x=>x[key])).size,entries.length)
for (const x of entries) {
  for (const key of ['title','summary','report','title_en','summary_en','report_en']) assert(x[key],x.id+' '+key)
  if (x.img) assert(existsSync(root+'/img/'+x.img),x.id)
  if (x.logo) assert(existsSync(root+'/logos/'+x.logo),x.id)
}
const today = new Date().toISOString().slice(0,10)
const first = today.slice(0,7)+'-01'
const top = entries.filter(x=>x.top && x.date>=first && (!x.deadline || x.deadline>=today)).sort((a,b)=>a.top!-b.top!)
const fresh = entries.filter(x=>x.added === process.env.DAY)
const live = process.argv.includes('--live')
const site = 'https://neuralthermal.com'
const browser = await chromium.launch({channel:'chrome',headless:true})
try {
  const page = await browser.newPage({viewport:{width:1280,height:900}})
  page.setDefaultTimeout(12000)
  const errors: string[] = []
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const {origin,pathname} = new URL(route.request().url())
    if (pathname === '/hub/api/hit') return route.fulfill({status:204})
    if (live || origin !== site) return route.continue()
    const path = (pathname.startsWith('/hub/')?'hub/public':'public')+pathname+(pathname.endsWith('/')?'index.html':'')
    return existsSync(path) ? route.fulfill({path}) : route.fulfill({status:404})
  })
  for (const lang of ['zh','en']) {
    await page.goto(site+'/hub/?lang='+lang,{waitUntil:'domcontentloaded'})
    await page.waitForSelector('#hub-tabs')
    await page.evaluate(()=>document.fonts.ready)
    assert.deepEqual(await page.evaluate(()=>window.NT_HUB_ITEMS),entries,'Site data does not match the checked-out edition')
    assert.deepEqual(await page.locator('.hs-slide').evaluateAll(es=>es.map(e=>new URL(e.href).searchParams.get('id'))),top.map(x=>x.id))
    for (const cat of ['top','ai','compute','oss','hf','contest','study','jobs']) {
      await page.locator(`[data-cat="${cat}"]`).click()
      const more = page.locator('#hub-more')
      for(let n=0; !(await more.evaluate(e=>e.hidden)); n++) {
        assert(n<entries.length/10)
        await more.click()
      }
      const dates = await page.locator('.hub-item time').evaluateAll(es=>es.map(e=>e.dateTime))
      assert(dates.every(d=>d>=first && d<=today))
      if (cat!=='top') assert.deepEqual(dates,[...dates].sort().reverse())
      const wrapped = await page.locator('.hub-item h2').evaluateAll(es=>es.filter(e=>e.getBoundingClientRect().height>parseFloat(getComputedStyle(e).lineHeight)+1).map(e=>e.textContent))
      assert.deepEqual(wrapped,[],lang+' '+cat+' title wraps')
    }
    for (const item of fresh.length ? fresh : top.slice(0,2)) {
      await page.goto(site+'/hub/a/?id='+item.id+'&lang='+lang,{waitUntil:'domcontentloaded'})
      assert((await page.locator('.hub-report').innerText()).length>=150)
      assert.equal(await page.locator('.hub-orig a').getAttribute('href'),item.url)
    }
    await page.setViewportSize({width:390,height:844})
    await page.goto(site+'/hub/?lang='+lang)
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await page.setViewportSize({width:1280,height:900})
  }
  const assets = new Set([...fresh,...top].flatMap(x=>[x.img && '/hub/img/'+x.img,x.logo && '/hub/logos/'+x.logo]).filter(Boolean))
  await page.evaluate(async paths=>{
    await Promise.all(paths.map(async path=>{
      const img = new Image()
      img.src=path
      await img.decode()
    }))
  }, [...assets])
  assert.deepEqual(errors,[])
  console.log(live?'Production':'Preview',entries.length,'entries,',top.length,'slides,',fresh.length,'new entries, both languages and mobile OK')
} finally {
  await browser.close()
}
