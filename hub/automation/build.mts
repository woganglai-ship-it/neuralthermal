import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, appendFileSync, existsSync, statSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import sharp from 'sharp'

type Entry = Record<string, string> & { id: string, cat: string, date: string, url: string }
const day = process.env.DAY!
const previous = process.env.PREVIOUS!
const root = 'hub/public/hub'
const read = (path: string) => readFileSync(path, 'utf8')
const sections = ['ai', 'compute', 'oss', 'hf', 'study', 'contest', 'jobs']
const required = ['id','cat','date','source','title','title_en','summary','summary_en','url','report','report_en']
const allowed = new Set([...required,'source_en','deadline','when','when_en','logo','imageUrl'])
const validDate = (s: string) => /^\d{4}-\d\d-\d\d$/.test(s) && new Date(s).toISOString().slice(0,10) === s
const current = (x: Entry) => x.date?.slice(0,7) === day.slice(0,7) && x.date <= day && (!x.deadline || x.deadline >= day)
function load(source: string): Entry[] {
  const ctx = { window: { NT_HUB_ITEMS: [] as Entry[] } }
  runInNewContext(source, ctx, {timeout: 1000})
  return structuredClone(ctx.window.NT_HUB_ITEMS)
}
function link(s: string) {
  const url = new URL(s)
  assert(url.protocol === 'https:' && !url.username && !url.password && url.hostname.includes('.'))
  assert(!/[\s<>"`\\]/.test(s))
  return url.href
}
function canonical(s: string) {
  const u = new URL(s)
  for (const key of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(key)) u.searchParams.delete(key)
  return (u.hostname.replace(/^www\./,'') + u.pathname.replace(/\/$/,'') + u.search)
}
assert(validDate(day) && /^[a-f0-9-]{36}$/.test(previous))
assert(!existsSync(`hub/issues/${day}.md`))
const draft = JSON.parse(read('draft/issue.json'))
const {items,top,closedJobs}: {items: Entry[], top: string[], closedJobs: string[]} = draft
assert(Array.isArray(items) && items.length <= 12 && Array.isArray(top) && top.length <= 5 && Array.isArray(closedJobs))
assert(new Set(top).size === top.length && new Set(closedJobs).size === closedJobs.length)
const file = root + '/items.js'
let source = read(file)
const before = load(source)
const oldTop = before.filter(x=>x.top).sort((a,b)=>Number(a.top)-Number(b.top))
if (!items.length && !closedJobs.length && !oldTop.some(x=>!current(x))) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY!, '无可核实的新条目或到期变化，保留当前版本。\n')
  process.exit(0)
}
const all = new Map(before.map(x=>[x.id, x]))
const urls = new Set(before.filter(x=>x.url).map(x=>canonical(x.url)))
const images = new Map<string, number>()
const log = [`# NT Hub ${day}`,'',`新增 ${items.length} 条。上一版本 \`${previous}\`。`,'']
for (const x of items) {
  assert(x && typeof x === 'object' && required.every(k=>Object.hasOwn(x,k)))
  for (const [key,value] of Object.entries(x)) {
    assert(allowed.has(key) && typeof value === 'string' && value.trim() && value.length < 3000)
    assert(!/[<>\u0000-\u0008\u000b-\u001f]/.test(value))
  }
  assert(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(x.id) && x.id.length < 90 && !all.has(x.id))
  assert(sections.includes(x.cat) && validDate(x.date) && current(x))
  assert(!x.deadline || validDate(x.deadline))
  assert(Boolean(x.when) === Boolean(x.when_en))
  assert(x.title.length <= 40 && x.title_en.length <= 75)
  assert(x.report.length >= 150 && x.report_en.split(/\s+/).length >= 90)
  assert(x.report.includes('\n\n') && x.report_en.includes('\n\n'))
  if (x.logo) assert(/^[\w.-]+\.(svg|jpg|png|webp)$/i.test(x.logo) && existsSync(root+'/logos/'+x.logo))
  x.url = link(x.url)
  assert(!urls.has(canonical(x.url)), 'Duplicate URL')
  urls.add(canonical(x.url))
  x.added = day
  if (x.imageUrl) {
    link(x.imageUrl)
    const path = `draft/${x.id}.source`
    assert(statSync(path).size <= 15*1024*1024)
    const image = sharp(path, {limitInputPixels: 40000000})
    const {width,format} = await image.metadata()
    assert(['jpeg','png','webp'].includes(format))
    images.set(x.id,width)
    x.img = x.id+'.jpg'
    assert(!existsSync(root+'/img/'+x.img))
    await image.rotate().resize(1400,1400,{fit:'inside',withoutEnlargement:true}).jpeg({quality:78}).toFile(root+'/img/'+x.img)
    delete x.imageUrl
  }
  all.set(x.id,x)
  log.push(`- ${x.cat} · ${x.date} · ${x.id} · ${x.url}` + (x.img ? ` · ${images.get(x.id)} px` : ''))
}
for (const id of closedJobs) {
  const x = all.get(id)
  assert(x && x.cat === 'jobs' && x.added !== day && current(x))
  x.deadline = day
  log.push(`- 已确认关闭的岗位 ${id}`)
}
assert(top.length || ![...all.values()].some(x=>current(x) && x.img && x.top))
log.push('','## Top 5','')
for (const [i,id] of top.entries()) {
  const x = all.get(id)
  assert(x && current(x) && x.img && !closedJobs.includes(id))
  const width = images.get(id) ?? (await sharp(root+'/img/'+x.img).metadata()).width
  assert(width >= 1200 || oldTop.some(o=>o.id === id), 'Top image below 1200px')
  log.push(`${i+1}. ${id}`)
}
if (items.length && top.length === 5) assert(!top.every(id=>oldTop.some(o=>o.id===id)), 'Unchanged Top 5')

// Keep existing comments and formatting. Only move rankings and close confirmed jobs.
source = source.replace(/^    (?:top|"top"): [1-5],\n/gm,'')
for (const id of closedJobs) {
  const marker = new RegExp('^    (?:id|"id"): "'+id+'",','m')
  const start = source.search(marker)
  assert(start >= 0)
  const end = source.indexOf('\n  }',start)
  assert(end > start)
  let block = source.slice(start,end)
  const deadline = /((?:deadline|"deadline"):\s*)"[^"]*"/
  block = deadline.test(block) ? block.replace(deadline,`$1"${day}"`) : block.replace(marker,`$&\n    "deadline": "${day}",`)
  source = source.slice(0,start)+block+source.slice(end)
}
const markers = ['物理 AI 与先进计算（ai / compute）','开源工具（oss）','论文与模型（hf）','硕博留学','会议与竞赛','实习与工作（jobs）']
for (const [i,marker] of markers.entries()) {
  const entries = items.filter(x=>(x.cat === 'compute' ? 'ai' : x.cat) === ['ai','oss','hf','study','contest','jobs'][i])
  if (!entries.length) continue
  const pos = source.indexOf('/* ---------------- '+marker)
  assert(pos >= 0)
  const at = source.indexOf('\n',pos)+1
  source = source.slice(0,at)+entries.map(x=>'  '+JSON.stringify(x,null,2).replaceAll('\n','\n  ')+',\n').join('')+source.slice(at)
}
source = source.replace(/^    (?:id|"id"): "([a-z0-9-]+)",/gm,(line,id)=>top.includes(id) ? line+`\n    "top": ${top.indexOf(id)+1},` : line)
const result = load(source)
assert.equal(result.length,all.size)
for (const x of result) {
  const expected = {...all.get(x.id)}
  delete expected.top
  assert.equal(Number(x.top || 0), top.indexOf(x.id)+1)
  delete x.top
  assert.deepEqual(x,expected)
}
writeFileSync(file,source)
for (const html of ['/index.html','/a/index.html']) {
  const page = read(root+html)
  const version = /\?v=\d{8}[a-z]/g
  assert.equal(page.match(version)?.length,3)
  writeFileSync(root+html,page.replace(version,'?v='+day.replaceAll('-','')+'a'))
}
const notes = log.join('\n')+'\n'
writeFileSync(`hub/issues/${day}.md`,notes,{flag:'wx'})
appendFileSync(process.env.GITHUB_STEP_SUMMARY!,notes)
appendFileSync(process.env.GITHUB_OUTPUT!,'changed=yes\n')
