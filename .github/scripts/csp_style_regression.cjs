"use strict";
// All requests are handled in-memory from local files or aborted. No external network.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {chromium} = require("playwright");
const ROOT = fs.realpathSync(process.argv[2] || ".");
const ORIGIN = "https://csp-style-fixture.invalid";
const TYPES = {".html":"text/html; charset=utf-8",".css":"text/css",".js":"application/javascript",".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".webp":"image/webp",".svg":"image/svg+xml",".ico":"image/x-icon",".woff":"font/woff",".woff2":"font/woff2",".json":"application/json"};
async function inspect(browser, viewport, pagePath, candidateHtml, header, collect) {
  const context=await browser.newContext({viewport,reducedMotion:"reduce",serviceWorkers:"block"});
  await context.addInitScript(()=>{
    window.__styleCspReports=[];
    document.addEventListener("securitypolicyviolation",e=>{
      window.__styleCspReports.push({directive:e.effectiveDirective,disposition:e.disposition});
    });
  });
  await context.route("**/*",route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==ORIGIN||!["GET","HEAD"].includes(request.method()))return route.abort();
    if(url.pathname===pagePath) return route.fulfill({status:200,contentType:TYPES[".html"],headers:header?{"Content-Security-Policy-Report-Only":header}:{},body:candidateHtml});
    try {
      let relative=decodeURIComponent(url.pathname).replace(/^\/+/, "");
      if(relative.split("/").some(s=>s.startsWith(".")))return route.abort();
      const file=fs.realpathSync(path.resolve(ROOT,relative));
      if(!file.startsWith(ROOT+path.sep)||!fs.statSync(file).isFile()||!TYPES[path.extname(file)])return route.abort();
      return route.fulfill({status:200,contentType:TYPES[path.extname(file)],body:fs.readFileSync(file)});
    } catch {return route.abort();}
  });
  try {
    const page=await context.newPage(), errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    const response=await page.goto(ORIGIN+pagePath,{waitUntil:"load"});
    assert.equal(response.status(),200);
    if(header)assert.equal(response.headers()["content-security-policy-report-only"],header);
    assert.equal(response.headers()["content-security-policy"],undefined);
    await page.evaluate(async()=>{await document.fonts.ready;});
    const result=await collect(page);
    await page.waitForTimeout(150);
    assert.deepEqual(errors,[]);
    if(header) assert.deepEqual(await page.evaluate(()=>window.__styleCspReports),[],"Unexpected CSP browser reports");
    return result;
  } finally {await context.close();}
}
async function main() {
  const browser=await chromium.launch({headless:true});
  try {
    for(const viewport of [{width:1440,height:900},{width:390,height:844},{width:900,height:900},{width:901,height:900}]){
      const old=await inspect(browser,viewport,PAGE,baseline,null,collect);
      const next=await inspect(browser,viewport,PAGE,html,policy,collect);
      assert.deepEqual(next,old,"CSP style refactor changed computed layout at "+viewport.width+"px");
      console.log("PASS",viewport.width+"px",JSON.stringify(next));
    }
  }finally{await browser.close();}
}
const PAGE="/",html=fs.readFileSync(path.join(ROOT,"index.html"),"utf8");
const brandStyle="height:82px;width:auto;display:block;filter:drop-shadow(0 8px 14px rgba(0,0,0,.12));";
const heroStyle="width:100%;max-width:420px;height:auto;display:block;margin:auto;filter:drop-shadow(0 20px 30px rgba(0,0,0,.18));";
assert.equal((html.match(/class="brand-badge"/g)||[]).length,1);
assert.equal((html.match(/class="hero-badge"/g)||[]).length,1);
assert.doesNotMatch(html,/\sstyle\s*=/i);
const baseline=html.replace('class="brand-badge"','style="'+brandStyle+'"').replace('class="hero-badge"','style="'+heroStyle+'"');
const policy="default-src 'self'; script-src 'self' 'sha256-XzgUe5OFqmw92fRcUj4AjwYpGUNdPyxTpzMkUICgemM='; script-src-attr 'none'; style-src 'self'; style-src-attr 'none'; img-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; media-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; frame-src 'none'; frame-ancestors 'self'; form-action 'none';";
async function collect(page) {
  assert.equal(await page.locator("h1").count(),1);
  assert.equal(await page.locator("#year").textContent(),String(new Date().getFullYear()));
  const data=await page.evaluate(()=>{
    const nodes=[document.querySelector(".brand img"),document.querySelector(".hero-panel img")];
    const images=nodes.map(el=>{
      const s=getComputedStyle(el),r=el.getBoundingClientRect();
      return {width:s.width,height:s.height,maxWidth:s.maxWidth,display:s.display,margin:s.margin,filter:s.filter,flexShrink:s.flexShrink,x:r.x,y:r.y,w:r.width,h:r.height,loaded:el.complete&&el.naturalWidth>0};
    });
    return {images,links:[...document.querySelectorAll("a")].map(a=>a.getAttribute("href")),overflow:document.documentElement.scrollWidth};
  });
  assert.ok(data.images.every(i=>i.loaded),"Brand images failed to load");
  await page.keyboard.press("Tab");
  assert.equal(await page.locator(".skip-link").evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("main").evaluate(el=>el===document.activeElement),true);
  return data;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
