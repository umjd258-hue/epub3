"use strict";

// EPUBの内容を外部へ送らず、ブラウザ内だけでZIPを展開する。
class ZipArchive {
  constructor(buffer) { this.bytes = new Uint8Array(buffer); this.view = new DataView(buffer); this.entries = new Map(); this.readDirectory(); }
  u16(p) { return this.view.getUint16(p, true); }
  u32(p) { return this.view.getUint32(p, true); }
  readDirectory() {
    let end = this.bytes.length - 22;
    const floor = Math.max(0, this.bytes.length - 65557);
    while (end >= floor && this.u32(end) !== 0x06054b50) end--;
    if (end < floor) throw new Error("EPUBのZIP構造を確認できませんでした。");
    const count = this.u16(end + 10), decoder = new TextDecoder("utf-8");
    let p = this.u32(end + 16);
    for (let i = 0; i < count; i++) {
      if (this.u32(p) !== 0x02014b50) throw new Error("ZIPの索引が壊れています。");
      const method = this.u16(p + 10), size = this.u32(p + 20), nameLen = this.u16(p + 28), extraLen = this.u16(p + 30), commentLen = this.u16(p + 32);
      const name = decoder.decode(this.bytes.subarray(p + 46, p + 46 + nameLen));
      this.entries.set(this.clean(name), { method, size, offset:this.u32(p + 42) });
      p += 46 + nameLen + extraLen + commentLen;
    }
  }
  clean(path) { return path.replace(/^\/+/, "").split("/").reduce((a,x) => x === ".." ? (a.pop(),a) : x === "." || !x ? a : (a.push(x),a), []).join("/"); }
  async get(path) {
    const entry = this.entries.get(this.clean(path));
    if (!entry) throw new Error(`EPUB内に「${path}」がありません。`);
    const p = entry.offset, nameLen = this.u16(p + 26), extraLen = this.u16(p + 28), start = p + 30 + nameLen + extraLen;
    const compressed = this.bytes.subarray(start, start + entry.size);
    if (entry.method === 0) return compressed.slice();
    if (entry.method !== 8) throw new Error("対応していないZIP圧縮方式です。");
    return inflateRaw(compressed);
  }
  async text(path) { return new TextDecoder("utf-8").decode(await this.get(path)); }
}

function inflateRaw(input) {
  let pos = 0, out = new Uint8Array(Math.max(32768, input.length * 3)), length = 0;
  const bits = n => { let value=0; for(let i=0;i<n;i++) value |= ((input[pos>>3]>>(pos&7))&1)<<i, pos++; return value; };
  const ensure = n => { if(length+n<=out.length)return; const next=new Uint8Array(Math.max(out.length*2,length+n)); next.set(out); out=next; };
  const push = value => { ensure(1); out[length++]=value; };
  const reverse = (code,n) => { let r=0; while(n--) r=(r<<1)|(code&1),code>>=1; return r; };
  const table = lens => {
    const max=Math.max(...lens), counts=new Array(max+1).fill(0), next=new Array(max+1).fill(0), map=new Map();
    lens.forEach(n=>{if(n)counts[n]++;}); let code=0;
    for(let n=1;n<=max;n++) code=(code+counts[n-1])<<1,next[n]=code;
    lens.forEach((n,s)=>{if(n)map.set(`${n}:${reverse(next[n]++,n)}`,s);});
    return {map,max};
  };
  const symbol = t => { let code=0; for(let n=1;n<=t.max;n++){code|=bits(1)<<(n-1); const s=t.map.get(`${n}:${code}`); if(s!==undefined)return s;} throw new Error("圧縮データが壊れています。"); };
  const lengthBase=[3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  const lengthExtra=[0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  const distBase=[1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  const distExtra=[0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  let final=0;
  while(!final){
    final=bits(1); const type=bits(2);
    if(type===0){ pos=(pos+7)&~7; const n=bits(16); bits(16); ensure(n); for(let i=0;i<n;i++) out[length++]=bits(8); continue; }
    if(type===3) throw new Error("無効な圧縮ブロックです。");
    let lit,dist;
    if(type===1){ const ll=Array(288).fill(0).map((_,i)=>i<144?8:i<256?9:i<280?7:8); lit=table(ll); dist=table(Array(32).fill(5)); }
    else {
      const hlit=bits(5)+257, hdist=bits(5)+1, hclen=bits(4)+4, order=[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15], cl=Array(19).fill(0);
      for(let i=0;i<hclen;i++)cl[order[i]]=bits(3); const ct=table(cl), lens=[];
      while(lens.length<hlit+hdist){ const s=symbol(ct); if(s<16)lens.push(s); else { const repeat=s===16?bits(2)+3:s===17?bits(3)+3:bits(7)+11, value=s===16?lens[lens.length-1]:0; if(value===undefined)throw new Error("無効な符号です。"); for(let i=0;i<repeat;i++)lens.push(value); } }
      lit=table(lens.slice(0,hlit)); dist=table(lens.slice(hlit,hlit+hdist));
    }
    while(true){ const s=symbol(lit); if(s<256){push(s);continue;} if(s===256)break; const li=s-257, run=lengthBase[li]+bits(lengthExtra[li]), ds=symbol(dist), back=distBase[ds]+bits(distExtra[ds]); if(back>length)throw new Error("無効な参照距離です。"); ensure(run); for(let i=0;i<run;i++)out[length]=out[length-back],length++; }
  }
  return out.slice(0,length);
}

const $ = id => document.getElementById(id);
const state = { zip:null, opfDir:"", manifest:new Map(), spine:[], toc:[], section:0, page:0, pages:1, urls:[], settings:{ margin:32, direction:"ltr", gap:28, cover:"single", spread:"spread", fontSize:100, font:"serif", lineHeight:1.8 } };

function resolvePath(base, relative) { if (/^(data:|blob:|https?:|#)/i.test(relative)) return relative; const parts=(base+relative.split("#")[0]).split("/"); const clean=[]; for(const p of parts){if(p==="..")clean.pop();else if(p!=="."&&p)clean.push(p);} return clean.join("/"); }
function dirname(path) { return path.includes("/") ? path.slice(0,path.lastIndexOf("/")+1) : ""; }
function xml(text, label) { const doc=new DOMParser().parseFromString(text,"application/xml"); if(doc.querySelector("parsererror"))throw new Error(`${label}を読み取れません。`); return doc; }
function esc(value) { return value.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }

async function openBook(file) {
  showLoading(true);
  try {
    cleanup(); state.zip=new ZipArchive(await file.arrayBuffer());
    const container=xml(await state.zip.text("META-INF/container.xml"),"container.xml");
    const root=container.querySelector("rootfile")?.getAttribute("full-path"); if(!root)throw new Error("本文の場所が指定されていません。");
    state.opfDir=dirname(root); const opf=xml(await state.zip.text(root),"パッケージ文書");
    const title=opf.querySelector("metadata title, metadata dc\\:title")?.textContent?.trim() || file.name.replace(/\.epub$/i,"");
    $("bookTitle").textContent=title; $("displayTitle").value=title;
    state.manifest.clear(); opf.querySelectorAll("manifest item").forEach(item=>state.manifest.set(item.getAttribute("id"),{ href:item.getAttribute("href"), type:item.getAttribute("media-type"), properties:item.getAttribute("properties")||"" }));
    state.spine=[...opf.querySelectorAll("spine itemref")].map(x=>state.manifest.get(x.getAttribute("idref"))).filter(Boolean);
    if(!state.spine.length)throw new Error("本文がありません。");
    const progression=opf.querySelector("spine")?.getAttribute("page-progression-direction"); if(progression==="rtl")state.settings.direction="rtl",$("directionSetting").value="rtl";
    await loadToc(opf); renderToc(); state.section=0; state.page=0;
    $("welcome").classList.add("hidden"); $("reader").classList.remove("hidden"); await renderSection();
  } catch(error) { cleanup(); alert(`EPUBを開けませんでした。\n${error.message}`); $("fileInput").value=""; }
  finally { showLoading(false); }
}

async function loadToc(opf) {
  state.toc=[]; const nav=[...state.manifest.values()].find(x=>x.properties.split(/\s+/).includes("nav"));
  if(nav){ const path=resolvePath(state.opfDir,nav.href),doc=new DOMParser().parseFromString(await state.zip.text(path),"text/html"); const node=doc.querySelector('nav[epub\\:type="toc"],nav[type="toc"],nav'); if(node)state.toc=[...node.querySelectorAll("a[href]")].map(a=>({label:a.textContent.trim(),href:resolvePath(dirname(path),a.getAttribute("href"))})); return; }
  const tocId=opf.querySelector("spine")?.getAttribute("toc"), ncx=state.manifest.get(tocId);
  if(ncx){ const path=resolvePath(state.opfDir,ncx.href),doc=xml(await state.zip.text(path),"目次"); state.toc=[...doc.querySelectorAll("navPoint")].map(n=>({label:n.querySelector("navLabel text")?.textContent.trim()||"項目",href:resolvePath(dirname(path),n.querySelector("content")?.getAttribute("src")||"")})); }
}

async function blobUrl(path) {
  const clean=path.split("#")[0], cached=state.urls.find(x=>x.path===clean); if(cached)return cached.url;
  const bytes=await state.zip.get(clean), ext=clean.split(".").pop().toLowerCase(), mime={jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",gif:"image/gif",svg:"image/svg+xml",webp:"image/webp",woff:"font/woff",woff2:"font/woff2",ttf:"font/ttf"}[ext]||"application/octet-stream";
  const url=URL.createObjectURL(new Blob([bytes],{type:mime})); state.urls.push({path:clean,url}); return url;
}
async function rewriteCss(css,base) { const matches=[...css.matchAll(/url\(\s*(['"]?)([^)'"\s]+)\1\s*\)/gi)]; for(const m of matches){if(!/^(data:|blob:|https?:|#)/i.test(m[2])){try{css=css.replace(m[0],`url("${await blobUrl(resolvePath(base,m[2]))}")`);}catch{}}} return css; }

async function sectionHtml(index) {
  const item=state.spine[index], path=resolvePath(state.opfDir,item.href), base=dirname(path), doc=new DOMParser().parseFromString(await state.zip.text(path),"text/html");
  doc.querySelectorAll("script").forEach(n=>n.remove());
  for(const link of [...doc.querySelectorAll('link[rel~="stylesheet"][href]')]){try{const cssPath=resolvePath(base,link.getAttribute("href")),style=doc.createElement("style");style.textContent=await rewriteCss(await state.zip.text(cssPath),dirname(cssPath));link.replaceWith(style);}catch{link.remove();}}
  for(const style of doc.querySelectorAll("style"))style.textContent=await rewriteCss(style.textContent,base);
  for(const el of doc.querySelectorAll("img[src],image[href],image[xlink\\:href],audio[src],video[src],source[src]")){const attr=el.hasAttribute("src")?"src":el.hasAttribute("href")?"href":"xlink:href",value=el.getAttribute(attr);if(value&&!/^(data:|blob:|https?:)/i.test(value)){try{el.setAttribute(attr,await blobUrl(resolvePath(base,value)));}catch{}}}
  doc.querySelectorAll("a[href]").forEach(a=>{const href=a.getAttribute("href");if(href&&!/^(https?:|mailto:|tel:)/i.test(href))a.dataset.epubHref=resolvePath(base,href);a.setAttribute("href","#");});
  return "<!doctype html>"+doc.documentElement.outerHTML;
}

async function renderSection(targetPage=0) {
  showLoading(true); const frame=$("bookFrame"); frame.srcdoc=await sectionHtml(state.section);
  await new Promise(resolve=>frame.addEventListener("load",resolve,{once:true}));
  const doc=frame.contentDocument, landscape=innerWidth>innerHeight, spread=landscape&&state.settings.spread==="spread", width=frame.clientWidth/(spread?2:1), gap=state.settings.gap;
  const style=doc.createElement("style"); style.id="yomone-style"; style.textContent=`html,body{height:100%!important;min-height:100%!important;margin:0!important;overflow:hidden!important;background:#fff!important;color:#111!important}body{box-sizing:border-box!important;padding:${state.settings.margin}px!important;font-family:${state.settings.font}!important;font-size:${state.settings.fontSize}%!important;line-height:${state.settings.lineHeight}!important;column-width:${Math.max(120,width-gap)}px!important;column-gap:${gap}px!important;column-fill:auto!important}img,svg,video{max-width:100%!important;max-height:90vh!important;object-fit:contain}a{color:inherit!important;text-decoration:none!important}`; doc.head.appendChild(style);
  doc.querySelectorAll("a[data-epub-href]").forEach(a=>a.addEventListener("click",()=>goHref(a.dataset.epubHref)));
  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  const step=width+gap, totalWidth=Math.max(doc.documentElement.scrollWidth,doc.body.scrollWidth); state.pages=Math.max(1,Math.ceil((totalWidth-gap)/step)); state.page=Math.min(targetPage,state.pages-1); state.step=step; applyPage(); showLoading(false);
}
function applyPage(){const doc=$("bookFrame").contentDocument;if(!doc)return;const rtl=state.settings.direction==="rtl",x=state.page*state.step;doc.documentElement.scrollLeft=rtl?-x:x;doc.body.scrollLeft=rtl?-x:x;updateProgress();}
function updateProgress(){const absolute=state.spine.slice(0,state.section).length+state.section;$("progress").max=Math.max(0,state.spine.length-1);$("progress").value=absolute;$("pageIndicator").textContent=`${state.page+1} / ${state.pages}　章 ${state.section+1}/${state.spine.length}`;}
async function turn(delta){if(delta>0&&state.page<state.pages-1){state.page++;applyPage();return;}if(delta<0&&state.page>0){state.page--;applyPage();return;}const next=state.section+delta;if(next<0||next>=state.spine.length)return;state.section=next;await renderSection(delta<0?999999:0);}
async function goHref(href){const clean=href.split("#")[0],index=state.spine.findIndex(x=>resolvePath(state.opfDir,x.href)===clean);if(index>=0){state.section=index;await renderSection();closeDialogs();}}
function renderToc(){const root=$("tocList");root.replaceChildren();state.toc.forEach(item=>{const b=document.createElement("button");b.type="button";b.textContent=item.label;b.addEventListener("click",()=>goHref(item.href));root.appendChild(b);});if(!state.toc.length)root.textContent="目次は収録されていません。";}
async function searchBook(term){const results=[];for(let i=0;i<state.spine.length;i++){const path=resolvePath(state.opfDir,state.spine[i].href),doc=new DOMParser().parseFromString(await state.zip.text(path),"text/html"),text=(doc.body?.textContent||"").replace(/\s+/g," "),lower=text.toLocaleLowerCase(),needle=term.toLocaleLowerCase();let at=0;while((at=lower.indexOf(needle,at))>=0&&results.length<100){results.push({section:i,snippet:text.slice(Math.max(0,at-30),at+term.length+50)});at+=needle.length;}if(results.length>=100)break;}return results;}
function closeDialogs(){document.querySelectorAll("dialog[open]").forEach(d=>d.close());}
function showLoading(show){$("loading").classList.toggle("hidden",!show);}
function cleanup(){state.urls.forEach(x=>URL.revokeObjectURL(x.url));state.urls=[];state.zip=null;}
function syncSettings(){state.settings.margin=+$("marginSetting").value;state.settings.direction=$("directionSetting").value;state.settings.gap=+$("gapSetting").value;state.settings.cover=$("coverSetting").value;state.settings.spread=$("spreadSetting").value;state.settings.fontSize=+$("fontSizeSetting").value;state.settings.font=$("fontSetting").value;state.settings.lineHeight=+$("lineHeightSetting").value;$("fontSizeOutput").textContent=`${state.settings.fontSize}%`;if(state.zip)renderSection(state.page);}

$("fileInput").addEventListener("change",e=>{if(e.target.files[0])openBook(e.target.files[0]);});
$("closeBook").addEventListener("click",()=>{cleanup();$("reader").classList.add("hidden");$("welcome").classList.remove("hidden");$("fileInput").value="";});
$("prevPage").addEventListener("click",()=>turn(-1)); $("nextPage").addEventListener("click",()=>turn(1));
$("tapPrev").addEventListener("click",()=>turn(state.settings.direction==="rtl"?1:-1)); $("tapNext").addEventListener("click",()=>turn(state.settings.direction==="rtl"?-1:1));
$("viewport").addEventListener("click",e=>{if(e.target===$("viewport")||e.target===$("bookFrame"))$("reader").classList.toggle("chrome-hidden");});
let touchX=0,touchY=0;$("viewport").addEventListener("touchstart",e=>{touchX=e.changedTouches[0].clientX;touchY=e.changedTouches[0].clientY;},{passive:true});$("viewport").addEventListener("touchend",e=>{const dx=e.changedTouches[0].clientX-touchX,dy=e.changedTouches[0].clientY-touchY;if(Math.abs(dx)>55&&Math.abs(dx)>Math.abs(dy))turn((dx<0)!==(state.settings.direction==="rtl")?1:-1);},{passive:true});
$("progress").addEventListener("change",async e=>{state.section=+e.target.value;await renderSection();});
$("openSettings").addEventListener("click",()=>$("settings").classList.remove("hidden"));$("closeSettings").addEventListener("click",()=>{$("settings").classList.add("hidden");$("bookTitle").textContent=$("displayTitle").value.trim()||"名称未設定";});
document.querySelectorAll("#settings select,#settings input[type=range]").forEach(el=>el.addEventListener("change",syncSettings));
$("openToc").addEventListener("click",()=>$("tocDialog").showModal());$("openSearch").addEventListener("click",()=>$("searchDialog").showModal());document.querySelectorAll("[data-close]").forEach(b=>b.addEventListener("click",()=>$(b.dataset.close).close()));
$("searchForm").addEventListener("submit",async e=>{e.preventDefault();const term=$("searchInput").value.trim();if(!term)return;$("searchStatus").textContent="検索中…";const results=await searchBook(term),root=$("searchResults");root.replaceChildren();results.forEach(r=>{const li=document.createElement("li"),b=document.createElement("button");b.type="button";b.innerHTML=esc(r.snippet).replace(new RegExp(esc(term).replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"gi"),m=>`<mark>${m}</mark>`);b.addEventListener("click",async()=>{state.section=r.section;await renderSection();closeDialogs();});li.appendChild(b);root.appendChild(li);});$("searchStatus").textContent=results.length?`${results.length}件（最大100件）`:`「${term}」は見つかりませんでした。`;});
let resizeTimer;addEventListener("resize",()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(state.zip)renderSection(state.page);},180);});addEventListener("beforeunload",cleanup);
