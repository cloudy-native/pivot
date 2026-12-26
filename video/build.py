import json,re,html,os
# Writes the HyperFrames project in build/ from the captions, the captured app screens and world.js.
os.chdir(os.path.dirname(os.path.abspath(__file__)))
ST='states/'; OUT='build/'
C=json.load(open('captions.json')); rd=lambda n:open(ST+n+'.html').read().replace('offline demo','alex@example.com')
css=open(ST+'app.css').read()
# pull keyframes out, scope the rest
kf=re.findall(r'@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}',css)
for k in kf: css=css.replace(k,'')
css=css.replace(':root[data-theme="light"]','&').replace(':root[data-theme="dark"]','.never').replace(':root','&').replace('color-scheme: light dark','color-scheme: light')
css=re.sub(r'system-ui, -apple-system, "Segoe UI", sans-serif','Inter, sans-serif',css); css=re.sub(r'ui-monospace[^;}]*?monospace','"Film Mono", monospace',css)
css=re.sub(r'(transition|animation)(-[a-z-]+)?:[^;}]+;','',css)
css=css.replace('@media (max-width: 600px), (pointer: coarse)','@media (max-width: 600px)').replace('@media (hover: hover)','@media all').replace('@media (hover: none)','@media not all')
open(OUT+'assets/app.css','w').write('\n'.join(kf)+'\n.app {\n'+css+'\n}\n')
open(OUT+'assets/film.css','w').write(open('film.css').read().replace('assets/fonts/','fonts/'))
CUR='<svg class="f-cur" viewBox="0 0 22 22"><path d="M3 2l14 8-6.2 1.6L7.6 17z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>'
LOGO='<svg viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#3b5bdb"/><rect x="3.5" y="5" width="25" height="22" rx="3.5" fill="#ffc04d"/><rect x="5.5" y="10.5" width="21" height="13.5" rx="1" fill="#fff"/><path transform="translate(16 17.25) scale(.4) translate(-16 -16)" d="M21.5 10.5A5.5 5.5 0 1 0 16 16A5.5 5.5 0 1 1 10.5 21.5" fill="none" stroke="#14182b" stroke-width="6" stroke-linecap="round"/></svg>'
def web(i,states,quiet=True):
    return f'<div class="f-win f-web" id="{i}"><div class="f-bar"><i></i><i></i><i></i><span><b>app.stephen.cloud</b></span></div><div class="view app{" quiet" if quiet else ""}">'+''.join(f'<div class="f-st {s}">{rd(s)}</div>' for s in states)+'</div></div>'
HD='<div class="hd"><span class="o"> ▐▛███▜▌ </span>  <b>Claude Code</b> <span class="d">v2.1.359</span>\n<span class="o">▝▜█████▛▘</span>  <span class="d">Opus 5.6</span>\n<span class="o">  ▘▘ ▝▝  </span>  <span class="d">~/code/slowglass</span>\n </div>'
def panel(i,states):
    """Only the open task, cut out of the page: its title down to what it waits for."""
    return f'<div class="f-win f-panel" id="{i}"><div class="app">'+''.join(f'<div class="f-st {s}">{rd(s)}</div>' for s in states)+'</div></div>'
def lanes(i,name,swaps):
    """A drawing from docs/github-cases.md, with its steps and arrows apart so that they can arrive one by one."""
    svg=open(f'../docs/images/{name}.svg').read()
    for a,b in swaps: svg=svg.replace(a,b)
    svg=re.sub(r'font-family="[^"]*"','font-family="Inter"',svg,count=1)
    top,*boxes=re.split(r'(?=<rect [^>]*rx="8")',svg)
    n=len(boxes); end=boxes[-1].rindex('</text>')+7; boxes[-1],foot=boxes[-1][:end],'</svg>'
    top=re.sub(r'<path (?=[^>]*marker-end)','<path class="arrow" ',top)
    return f'<div class="f-win f-lanes" id="{i}"><div class="roll">{top}'+''.join(f'<g class="step">{b}</g>' for b in boxes)+f'{foot}</div><div class="head">{top}</svg></div></div>'
def term(i,lines,head=True):
    b=HD if head else ''
    for k,(cls,txt) in enumerate(lines): b+=f'<div class="ln {cls}" id="{i}-l{k}">{txt}</div>'
    return f'<div class="f-win f-term" id="{i}"><div class="f-bar"><i></i><i></i><i></i><span>slowglass — claude — 95×26</span></div><div class="body">{b}<div class="box">&gt; <u></u></div></div></div>'
T=lambda s:f'<span class="f-typed">{s}</span>'
G='<span class="g">⏺</span> '; D=lambda s:f'<span class="d">{s}</span>'
HELP='''
const show=(s,t)=>tl.set(s,{opacity:1},t), hide=(s,t)=>tl.set(s,{opacity:0},t);
const swap=(a,b,t)=>{hide(a,t);show(b,t)};
const line=(s,t)=>tl.fromTo(s,{opacity:0,x:-14},{opacity:1,x:0,duration:.16,ease:"power3.out"},t);
const type=(s,t,d)=>{const n=document.querySelector(s+" .f-typed").textContent.length;tl.set(s,{opacity:1},t);tl.fromTo(s+" .f-typed",{clipPath:"inset(0 100% 0 0)"},{clipPath:"inset(0 0% 0 0)",duration:d,ease:"steps("+n+")"},t)};
const cam=(s,v,t,d=.6,e="power3.inOut")=>tl.to(s,{...v,duration:d,ease:e},t);
// Zoom so that the point (x,y) of a 1280x764 window sits at (tx,ty) of the frame.
const at=(k,x,y,tx=960,ty=470)=>({scale:k,x:tx-960-(x-640)*k,y:ty-540-(y-382)*k});
const dot=(s,k,t)=>tl.fromTo(document.querySelectorAll(s+" .gatejoin .gd")[k],{scale:2.4,transformOrigin:"50% 50%"},{scale:1,duration:.4,ease:"back.out(2)",immediateRender:false},t);
const click=(c,t)=>{tl.to(c,{scale:.72,duration:.07},t-.07);tl.to(c,{scale:1,duration:.16,ease:"back.out(3)"},t)};
// The app's own whoosh (web/src/app/motion.ts): fly from where it was, leaning.
const whoosh=(s,dx,t)=>{tl.set(s,{position:"relative",zIndex:4},0);tl.fromTo(s,{x:dx,skewX:0,filter:"blur(0px)"},{x:dx*.45,skewX:dx/24>10?10:Math.max(-10,dx/24),filter:"blur(1.5px)",duration:.26,ease:"power2.in",immediateRender:false},t);tl.to(s,{x:-dx*.025,skewX:0,filter:"blur(0px)",duration:.28,ease:"power3.out"},t+.26);tl.to(s,{x:0,duration:.14},t+.54)};
'''
def comp(i,dur,body,js,css=''):
    open(OUT+f'compositions/{i}.html','w').write(f'''<template>
<style>#root{{position:absolute;inset:0}}{css}</style>
<div id="root" data-composition-id="{i}" data-width="1920" data-height="1080" data-duration="{dur}">{body}</div>
<script>
(()=>{{const tl=gsap.timeline({{paused:true}});{HELP}{js}
tl.set({{}},{{}},{dur});
window.__timelines["{i}"]=tl;}})();
</script>
</template>''')
# ---- sky, clock chip, captions
SKY=[[0,"#070a20","#1d2656"],[1.8,"#141b4a","#7c4a78"],[2.2,"#3b4a9e","#ffa57c"],[3.0,"#4a68c8","#ffc08f"],[3.45,"#6fb4ff","#fff0cf"],[7.7,"#8ec5ff","#ffe9bd"],[7.95,"#1a0e0b","#2a1510"],[9,"#0f1330","#232c63"],[17.9,"#0f1330","#232c63"],[18.1,"#8cc3ff","#ffe9bd"],[38.2,"#8cc3ff","#ffe9bd"],[38.4,"#4f8df5","#cfe3ff"],[63.7,"#4f8df5","#cfe3ff"],[63.9,"#ffb52e","#ffe29a"],[67.6,"#ffb52e","#ffe29a"],[67.8,"#9d84f5","#e9ddff"],[85.9,"#9d84f5","#e9ddff"],[86.1,"#12183f","#ff7a45"],[88.6,"#ff8a4c","#ffd3a1"],[103.9,"#ff8a4c","#ffd3a1"],[104.1,"#e8563a","#ffc08f"],[107.9,"#c23a5e","#ffa07a"],[108.6,"#2a0a4a","#ff4f9a"],[113.4,"#1a0636","#ff4f9a"],[113.6,"#3b5bdb","#2c48b8"],[120,"#3b5bdb","#2c48b8"]]
comp('sky',120,'<div id="sky-bg" style="position:absolute;inset:0"></div><div id="sky-sun" style="position:absolute;left:0;top:0;width:360px;height:360px;border-radius:50%"></div>',f'''
const K={json.dumps(SKY)},bg=document.getElementById("sky-bg"),sun=document.getElementById("sky-sun"),mix=gsap.utils.interpolate;
const N=[[0,960,1500,1],[3.2,960,1300,1],[3.6,1450,120,1],[7.6,1500,90,1],[7.9,1500,-700,1],[18,300,-700,1],[18.3,240,110,1],[38,420,60,1],[63.8,900,-60,1.2],[86,1300,40,1.2],[104,1500,320,1.4],[107.9,1500,620,1.5],[108.5,780,-500,1.9],[109.3,780,300,2.1],[113.4,780,430,2.1],[113.6,780,1700,2]];
const pick=(A,t)=>{{let i=0;while(i<A.length-2&&A[i+1][0]<=t)i++;return[A[i],A[i+1],Math.min(1,Math.max(0,(t-A[i][0])/(A[i+1][0]-A[i][0])))]}};
const draw=t=>{{let[a,b,k]=pick(K,t);bg.style.background=`linear-gradient(${{mix(a[1],b[1],k)}},${{mix(a[2],b[2],k)}})`;[a,b,k]=pick(N,t);const e=k<.5?4*k**3:1-(-2*k+2)**3/2,m=j=>a[j]+(b[j]-a[j])*e;sun.style.transform=`translate(${{m(1)}}px,${{m(2)}}px) scale(${{m(3)}})`;
const v=t>108.2;sun.style.background=v?"linear-gradient(#ffd34d,#ff7a59 45%,#ff2f92)":"radial-gradient(circle,#fff 0 30%,#fff3cf 55%,#ffe39a 100%)";sun.style.webkitMaskImage=v?"linear-gradient(#000 0 46%,transparent 46% 48%,#000 48% 56%,transparent 56% 59%,#000 59% 67%,transparent 67% 71%,#000 71% 79%,transparent 79% 84%,#000 84% 91%,transparent 91%)":"none";sun.style.boxShadow=v?"none":"0 0 140px 50px rgb(255 240 190/.65)"}};
window.addEventListener("hf-seek",e=>draw(e.detail.time));draw(0);''')
comp('chip',102,'<div class="f-stage"><div class="f-chip" id="chip-box"><div id="chip-t">10:05</div></div></div>','''
const K=[[0,605],[19.3,612],[19.8,690],[45.2,722],[45.9,780],[49,784],[49.6,850],[67.4,868],[68,1005],[85.3,1016],[85.9,1090],[89.6,1096],[90.3,1140],[103,1140]],el=document.getElementById("chip-t"),o={t:0};
const f=()=>{const t=o.t;let i=0;while(i<K.length-2&&K[i+1][0]<=t)i++;const m=Math.floor(K[i][1]+(K[i+1][1]-K[i][1])*Math.min(1,(t-K[i][0])/(K[i+1][0]-K[i][0])));el.textContent=String(Math.floor(m/60)).padStart(2,"0")+":"+String(m%60).padStart(2,"0")};
tl.to(o,{t:102,duration:102,ease:"none",onUpdate:f},0);tl.fromTo("#chip-box",{y:220},{y:0,duration:.4,ease:"back.out(1.6)"},.9);tl.to("#chip-box",{y:220,duration:.3,ease:"power3.in"},94.6);''')
caps='';js=''
for n,(a,b,t) in enumerate(C):
    caps+=f'<div class="f-cap" id="cap-{n}"><div>'+''.join(f'<span>{html.escape(w)} </span>' if j<len(t.split())-1 else f'<span>{html.escape(w)}</span>' for j,w in enumerate(t.split()))+'</div></div>'
    js+=f'c({n},{a},{b});'
comp('captions',120,caps,'const c=(n,a,b)=>{const g="#cap-"+n;tl.set(g,{opacity:1},a);tl.fromTo(g+">div",{y:34,scale:.94},{y:0,scale:1,duration:.22,ease:"back.out(2)"},a);tl.fromTo(g+" span",{opacity:0,filter:"blur(6px)"},{opacity:1,filter:"blur(0px)",duration:.13,stagger:.045},a-.02);tl.to(g,{opacity:0,duration:.09},b-.09);tl.set(g,{opacity:0},b)};'+js)
# ---- intro wordmark 8-18
comp('intro',10.3,'<div class="f-stage"><div id="intro-w" style="position:absolute;left:850px;top:236px;color:#fff;font:800 232px/1 Inter;letter-spacing:-.05em">Stephen</div></div>','''
tl.fromTo("#intro-w",{x:-340,opacity:0,clipPath:"inset(0 0 0 100%)"},{x:0,opacity:1,clipPath:"inset(-10% -5% -20% 0%)",duration:.5,ease:"power4.out"},6.1);tl.to("#intro-w",{y:-700,duration:.6,ease:"power3.in"},9.35);''')
# ---- A 18-38.3
A=[('you','&gt; '+T('morning. where were we?')),('',' '),('',G+'<b>stephen</b> - checkin (MCP)'),('',D('  ⎿  Slowglass reverb · 5 ready · nothing needs you')),('',' '),
('',G+'Last night you found why Freeze clicks:'),('','  <b>the buffer stops in the middle of a wave.</b>'),('','  Next: fade it out over 20 ms, then test.'),('',' '),('',G+'<b>stephen</b> - start (MCP)(task: "GLASS-3")'),('',D('  ⎿  GLASS-3 is Doing'))]
comp('day-a',20.35,'<div class="f-stage">'+term('a-term',A)+web('a-web',['a0','a1'])+'</div>','''
tl.set("#a-web .a0",{opacity:1},0);tl.set(["#a-l1,#a-l4"],{opacity:1},0);
tl.fromTo("#a-term",{y:1300,x:150,rotationX:-50,scale:1.4},{y:45,rotationX:0,scale:1.4,duration:.75,ease:"expo.out"},.15);
type("#a-term-l0",1.0,1.1);line("#a-term-l2",2.7);line("#a-term-l3",3.7);
cam("#a-term",{scale:1.62,x:380,y:60},5.3,.5);
line("#a-term-l5",5.8);line("#a-term-l6",6.5);line("#a-term-l7",7.4);
cam("#a-term",{scale:1.4,x:150,y:45},10.6,.5);line("#a-term-l9",11.2);line("#a-term-l10",11.9);
cam("#a-term",{x:-1060,y:-70,scale:.8,rotationY:24},12.6,.7);
tl.fromTo("#a-web",{x:2200,y:-60,scale:1.2,rotationY:-40},{x:230,y:-60,scale:1.2,rotationY:0,duration:.75,ease:"expo.out"},12.55);
tl.to("#a-web",{...at(1.75,520,400,900,470),duration:.55,ease:"power3.inOut"},13.6);
swap("#a-web .a0","#a-web .a1",14.4);whoosh('#a-web .a1 .bcard[data-nav="i3"]',-206,14.4);
tl.fromTo('#a-web .a1 .bcard[data-nav="i3"]',{boxShadow:"0 0 0 0px #3b5bdb"},{boxShadow:"0 0 0 5px #ffc04d",duration:.2,immediateRender:false},14.95);
cam("#a-web",{scale:1.3,x:0,y:-40},16.6,.55);
tl.to(["#a-web","#a-term"],{y:-1500,rotationX:40,duration:.5,ease:"power3.in"},19.7);''')
# ---- B 38-64
B=[('you','&gt; '+T('fix it, then open a PR')),('',' '),('',G+'Fixed. Freeze now fades out over 20 ms.'),('',G+'<b>Bash</b>(git push origin fix/freeze-click)'),('',D('  ⎿  Opened pull request #42'))]
CAT='<svg viewBox="0 0 16 16"><path fill="#1f2328" d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>'
GH=f'''<div class="f-win f-gh" id="b-gh"><div class="f-bar"><i></i><i></i><i></i><span><b>github.com/you/slowglass/pull/42</b></span></div><div class="top">{CAT}<em>you /</em> slowglass</div><main><h1>Fade Freeze out over 20 ms (GLASS-3) <em>#42</em></h1><div class="rel"><div id="b-open"><span class="pill">Open</span><span class="meta"><b>you</b> wants to merge 2 commits into <code>main</code> from <code>fix/freeze-click</code></span></div><div id="b-merged" style="opacity:0"><span class="pill" style="background:#8250df">Merged</span><span class="meta"><b>you</b> merged 2 commits into <code>main</code> from <code>fix/freeze-click</code></span></div></div>
<div class="mb" id="b-mb"><div class="r"><s>✓</s><div><b>All checks have passed</b><p>3 successful checks</p></div></div><div class="r"><s>✓</s><div><b>No conflicts with base branch</b><p>Merging can be performed automatically.</p></div></div><span class="btn" id="b-btn">Merge pull request</span><div class="merged" id="b-done"><div class="r"><s>✓</s><div><b>Pull request successfully merged and closed</b><p>You're all set. The fix/freeze-click branch can be safely deleted.</p></div></div></div></div></main></div>'''
comp('day-b',25.85,'<div class="f-stage">'+term('b-term',B)+GH+web('b-web',['b1','b2','b3','b4','b5','b6'])+'<div class="f-dim" id="b-dim"></div>'+lanes('b-lanes','case-merge',[('TIDE-12','GLASS-3')])+CUR.replace('class="f-cur"','class="f-cur" id="b-cur"')+'</div>','''
tl.set("#b-term-l0",{opacity:1},0);line("#b-term-l2",.75);line("#b-term-l3",1.3);line("#b-term-l4",1.8);
tl.fromTo("#b-term",{scale:1.42,y:100,x:165},{scale:1.5,x:225,y:120,duration:2.4,ease:"power1.out"},0);
tl.to("#b-term",{x:-2100,rotationY:35,duration:.45,ease:"power3.in"},2.35);
tl.fromTo("#b-gh",{x:2200,y:-50,scale:1.25,rotationY:-35},{x:0,rotationY:0,duration:.6,ease:"expo.out"},2.65);
cam("#b-gh",at(1.6,520,480,960,430),3.4,.5);
tl.set("#b-cur",{opacity:1},3.3);tl.fromTo("#b-cur",{x:1700,y:1000,scale:1},{x:436,y:428,duration:.75,ease:"power3.inOut"},3.4);click("#b-cur",4.35);
tl.to("#b-btn",{scale:.95,duration:.08,yoyo:true,repeat:1},4.3);
tl.to("#b-done",{opacity:1,duration:.04},4.5);tl.set("#b-mb",{borderColor:"#8250df"},4.5);hide("#b-open",4.5);show("#b-merged",4.5);
tl.to("#b-cur",{opacity:0,duration:.1},4.9);
tl.to("#b-gh",{x:-2300,rotationY:35,duration:.4,ease:"power3.in"},5.15);
show("#b-web .b1",0);tl.fromTo("#b-web",{...at(1.75,420,400,900,470),x:2600},{...at(1.75,420,400,900,470),duration:.5,ease:"expo.out"},5.4);
swap("#b-web .b1","#b-web .b2",6.35);whoosh('#b-web .b2 .bcard[data-nav="i3"]',-267,6.35);
cam("#b-web",{scale:1.3,x:0,y:-40},7.9,.5);
cam("#b-web",at(2.3,1015,285,1000,430),8.9,.55);
tl.fromTo("#b-web .b2 .donewhen li",{x:0},{x:10,duration:.12,stagger:.22,yoyo:true,repeat:1,ease:"power2.out"},11.3);
swap("#b-web .b2","#b-web .b3",14.3);tl.fromTo("#b-web .b3 .donewhen li:nth-child(1)",{backgroundColor:"#ffe3a8",x:40},{backgroundColor:"rgba(255,227,168,0)",x:0,duration:.7,ease:"power3.out",immediateRender:false},14.3);
swap("#b-web .b3","#b-web .b4",15.5);tl.fromTo("#b-web .b4 .donewhen li:nth-child(2)",{backgroundColor:"#ffe3a8",x:40},{backgroundColor:"rgba(255,227,168,0)",x:0,duration:.7,ease:"power3.out",immediateRender:false},15.5);
tl.to("#b-dim",{opacity:.82,duration:.35},16.95);tl.to("#b-dim",{opacity:0,duration:.3},19.6);
swap("#b-web .b4","#b-web .b5",20.1);tl.fromTo("#b-web .b5 .donewhen li:nth-child(3)",{backgroundColor:"#ffe3a8",x:40},{backgroundColor:"rgba(255,227,168,0)",x:0,duration:.6,ease:"power3.out",immediateRender:false},20.1);
dot("#b-web .b3",0,14.3);dot("#b-web .b4",1,15.5);dot("#b-web .b5",2,20.1);
tl.fromTo("#b-web .b5 .gatejoin .go",{scale:0,transformOrigin:"50% 50%"},{scale:1,duration:.4,ease:"back.out(3)",immediateRender:false},20.35);
tl.fromTo("#b-cur",{x:1700,y:1000},{x:1018,y:832,duration:.5,ease:"power3.inOut",immediateRender:false},20.85);tl.set("#b-cur",{opacity:1},20.85);click("#b-cur",21.45);
swap("#b-web .b5","#b-web .b6",21.5);tl.to("#b-cur",{opacity:0,duration:.15},21.75);
cam("#b-web",{scale:1.35,x:0,y:-40},21.55,.5);whoosh('#b-web .b6 .bcard[data-nav="i3"]',-134,21.8);
// The round trip, drawn: who did what.
cam("#b-web",{x:-900,scale:1,rotationY:28},22.55,.5);
tl.fromTo("#b-lanes",{x:1900,rotationY:-35},{x:0,rotationY:0,duration:.5,ease:"expo.out"},22.6);
tl.set("#b-lanes .step",{opacity:0},0);tl.set("#b-lanes .roll .arrow",{opacity:0},0);
document.querySelectorAll("#b-lanes .step").forEach((e,i)=>{tl.fromTo(e,{opacity:0,scale:.5,transformOrigin:"50% 50%"},{opacity:1,scale:1,duration:.2,ease:"back.out(2)",immediateRender:false},22.8+i*.2)});
document.querySelectorAll("#b-lanes .roll .arrow").forEach((e,i)=>tl.to(e,{opacity:1,duration:.1},22.92+i*.2));
tl.to("#b-lanes .roll",{y:-506,duration:1.1,ease:"power1.inOut"},23.35);''')
# ---- lunch 63.8-67.8: three busy terminals
def mini(i,x,rot,ls): return f'<div class="f-win f-term" id="{i}" style="width:760px;height:520px;margin:-260px 0 0 -380px"><div class="f-bar"><i></i><i></i><i></i><span>{ls[0]}</span></div><div class="body" style="height:480px;font-size:23px">'+''.join(f'<div class="ln">{l}</div>' for l in ls[1])+'</div></div>'
L=[mini('l1',0,0,('crumb-2 — claude',[G+'<b>Update</b>(Alarm.swift)',D('  ⎿  +42 -17'),G+'Running the tests',D('  ⎿  61 passed'),G+'<b>stephen</b> - log (MCP)',D('  ⎿  CRUMB-1')])),mini('l2',0,0,('bus-FINAL — claude',[G+'<b>Write</b>(rain.glsl)',D('  ⎿  88 lines'),G+'Rain falls sideways now',D('  ⎿  60 fps'),G+'<b>stephen</b> - log (MCP)',D('  ⎿  BUS-1')])),mini('l3',0,0,('gremlin — claude',[G+'<b>Read</b>(receipt-31.jpg)',D('  ⎿  crumpled'),G+'It says 99.995',D('  ⎿  hm'),G+'<b>stephen</b> - log (MCP)',D('  ⎿  GREM-1')]))]
comp('lunch',4.1,'<div class="f-stage">'+''.join(L)+'</div>','''
[["#l1",-600,-200,-14],["#l2",600,-190,12],["#l3",0,-280,0]].forEach(([s,x,y,r],i)=>{tl.fromTo(s,{x:x*2.6,y:y,rotation:r*2,scale:1.05},{x,y,rotation:r*.5,duration:.55,ease:"expo.out"},.25+i*.08);tl.fromTo(s+" .ln",{opacity:0},{opacity:1,duration:.05,stagger:.36},.5+i*.13);tl.to(s,{y:-1200,duration:.4,ease:"power3.in"},3.35+i*.05)});''')
# ---- C 67.7-86
CC=[('',G+'Two tails for Freeze. Both pass every test.'),('','  I can\'t hear which one is nicer.'),('',' '),('',G+'<b>stephen</b> - needs_you (MCP)(task: "GLASS-4",'),('','      choices: ["A: Short and dark", "B: Long and glassy"])'),('',D('  ⎿  GLASS-4 needs you. Decide.')),('',' '),('',G+'<b>stephen</b> - start (MCP)(task: "GLASS-5")'),('',G+'Meanwhile: the preset browser.'),('',' '),('',G+'You picked <b>B: Long and glassy</b>. Setting the default.')]
comp('day-c',18.35,'<div class="f-stage">'+term('c-term',CC,False)+panel('c-wait',['w0','w1'])+web('c-web',['c1','c2'])+'<div class="f-dim" id="c-dim"></div>'+CUR.replace('class="f-cur"','class="f-cur" id="c-cur"')+f'<div class="f-note" id="c-note">{LOGO}<div><b>GLASS-4 needs you</b><p>Play A, then B. Which one is the default?</p></div></div></div>','''
tl.fromTo("#c-term",{scale:1.55,y:120,x:262},{scale:1.55,y:120,x:262,duration:.1},0);
line("#c-term-l0",.8);line("#c-term-l1",2.7);line("#c-term-l3",5.4);line("#c-term-l4",5.55);line("#c-term-l5",6.3);
tl.fromTo("#c-note",{x:760,opacity:1},{x:0,opacity:1,duration:.45,ease:"back.out(1.3)",immediateRender:false},6.7);
tl.to("#c-note",{x:760,duration:.3,ease:"power3.in"},7.95);
// Beside the terminal, the task that waits for this answer and for the next one.
cam("#c-term",{scale:.86,x:-310,y:20,rotationY:10},7.95,.5);show("#c-wait .w0",0);
tl.fromTo("#c-wait",{x:1500,y:-60,rotationY:-40,scale:1.85},{x:430,rotationY:-6,duration:.55,ease:"expo.out"},8.0);
line("#c-term-l7",8.4);swap("#c-wait .w0","#c-wait .w1",8.95);dot("#c-wait .w1",2,8.95);line("#c-term-l8",9.2);
tl.to("#c-wait",{x:1900,duration:.4,ease:"power3.in"},10.3);tl.to("#c-term",{x:-2100,rotationY:35,duration:.45,ease:"power3.in"},10.35);
show("#c-web .c1",0);tl.fromTo("#c-web",{...at(2.15,960,240,960,420),x:2600},{...at(2.15,960,240,960,420),duration:.5,ease:"expo.out"},10.6);
tl.to("#c-dim",{opacity:.86,duration:.25},11.05);tl.to("#c-dim",{opacity:0,duration:.25},15.0);
tl.set("#c-cur",{opacity:1},14.9);tl.fromTo("#c-cur",{x:1600,y:1000},{x:935,y:508,duration:.5,ease:"power3.inOut"},14.9);click("#c-cur",15.5);
swap("#c-web .c1","#c-web .c2",15.6);tl.to("#c-cur",{opacity:0,duration:.12},15.8);
tl.to("#c-web",{x:2600,duration:.4,ease:"power3.in"},15.95);tl.to("#c-term",{x:262,y:120,scale:1.55,rotationY:0,duration:.5,ease:"expo.out"},16.2);line("#c-term-l10",16.5);''')
# ---- F 86-104
comp('day-f',18.1,'<div class="f-stage">'+web('f-web',['f0','f1','f2','f3','f4'])+CUR.replace('class="f-cur"','class="f-cur" id="f-cur"')+'</div>','''
show("#f-web .f0",0);
tl.fromTo("#f-web",{scale:.02,x:0,y:-40,rotation:-8,opacity:0},{scale:1.3,rotation:0,opacity:1,duration:.55,ease:"expo.out"},2.85);
cam("#f-web",at(1.8,970,125,960,50),5.0,.55);
tl.set("#f-cur",{opacity:1},7.2);
const go=(x,y,t,a,b)=>{tl.to("#f-cur",{x,y,duration:.4,ease:"power3.inOut"},t-.45);click("#f-cur",t);swap(a,b,t+.06);tl.fromTo(b+" .homegrid>.box .place",{y:46},{y:0,duration:.3,ease:"power3.out",immediateRender:false},t+.06)};
tl.set("#f-cur",{x:1700,y:1000},0);
const P=(x,y)=>[960+(x-970)*1.8,50+(y-125)*1.8];
go(...P(790,254),8.7,"#f-web .f0","#f-web .f1");go(...P(750,254),10.3,"#f-web .f1","#f-web .f2");go(...P(785,254),11.9,"#f-web .f2","#f-web .f3");go(...P(800,254),13.5,"#f-web .f3","#f-web .f4");
tl.to("#f-cur",{opacity:0,duration:.15},14.1);cam("#f-web",at(2.0,960,170,960,400),14.2,.5);
cam("#f-web",{scale:1.2,x:0,y:-40},16.9,.4);''')
comp('day-g',4.7,'<div class="f-stage">'+web('g-web',['h0'])+'</div>','''
show("#g-web .h0",0);tl.fromTo("#g-web",{...at(2,470,190,960,380),y:1700,rotationX:30},{...at(2,470,190,960,380),rotationX:0,duration:.65,ease:"expo.out"},.2);
tl.fromTo("#g-web .rvrow",{opacity:0,clipPath:"inset(0 0 100% 0)"},{opacity:1,clipPath:"inset(0 0 -20% 0)",duration:.35,stagger:.26,ease:"power2.out"},.6);
cam("#g-web",at(1.75,480,515,960,430),1.1,1.7,"power2.inOut");tl.to("#g-web",{y:-1900,duration:.4,ease:"power3.in"},4.05);''')
comp('end',6.6,'<div class="f-stage"><div id="end-t" style="position:absolute;left:860px;top:250px;width:1040px;color:#fff"><h1 id="end-h" style="margin:0;font:800 104px/1.02 Inter;letter-spacing:-.045em">Run your private<br>instance today</h1><div id="end-u" style="display:inline-block;margin-top:40px;background:#ffc04d;color:#14182b;border-radius:22px;padding:20px 40px 26px;font:800 116px/1 Inter;letter-spacing:-.04em">stephen.cloud</div><p id="end-s" style="margin:44px 0 0;font:600 46px/1.2 Inter;letter-spacing:-.02em;color:#d5daf0">Hosted sign-ups coming soon</p></div></div>','''
tl.fromTo("#end-h",{x:1300},{x:0,duration:.55,ease:"expo.out"},.75);tl.fromTo("#end-u",{scale:0,rotation:-6,transformOrigin:"0% 50%"},{scale:1,rotation:0,duration:.5,ease:"back.out(1.7)"},1.35);tl.fromTo("#end-s",{opacity:0,y:30},{opacity:1,y:0,duration:.4,ease:"power3.out"},1.8);''')
comp('world',120,'<canvas id="world-canvas" width="1920" height="1080" style="position:absolute;inset:0;width:1920px;height:1080px"></canvas>','')
p=OUT+'compositions/world.html'; s=open(p).read(); a=s.index('<script>'); open(p,'w').write(s[:a]+'<script>\n'+open('world.js').read()+'</script>\n</template>')
# ---- root
H=[('sky',0,120,0),('world',0,120,5),('intro',7.9,10.3,10),('day-a',18,20.35,10),('day-b',38.35,25.55,10),('lunch',63.9,3.9,10),('day-c',67.8,18.25,10),('day-f',86.05,18.0,10),('day-g',104.05,4.65,10),('end',113.5,6.5,45),('chip',18,102,50),('captions',0,120,60)]
tr={'sky':0,'world':1,'chip':3,'captions':4}
sfx=[('whoosh',t-.25,.5) for t in (18,38.35,63.9,67.8,86,104,113.5)]+[('impact-bass-1',.7,.35),('impact-bass-1',2.1,.35),('impact-bass-2',3.4,.6),('impact-bass-2',13.3,.6),('typing',19,.5),('click',42.7,.8),('click',59.8,.8),('click',83.3,.8),('notification',74.45,.5),('sparkle',60.05,.4),('whoosh-short',60.9,.5),('whoosh-short',75.75,.4)]+[('click',86.05+t,.8) for t in (8.7,10.3,11.9,13.5)]+[('sparkle',100.5,.45),('whoosh-short',32.4,.5),('whoosh-short',44.7,.5),('whoosh-short',40.9,.4),('whoosh-short',43.6,.4),('whoosh-short',78.3,.4),('pop',52.65,.5),('pop',53.85,.5),('pop',58.45,.5),('pop',76.75,.4),('whoosh-cinematic',107.6,.45),('impact-bass-1',110.1,.4),('impact-bass-2',114.4,.5)]
DUR={'whoosh':.57,'whoosh-short':.57,'impact-bass-1':2.1,'impact-bass-2':2.59,'typing':1.54,'click':.36,'notification':2.4,'sparkle':1.8,'pop':.72,'whoosh-cinematic':5.5}
lanes=[];au=''
for n,(f,t,v) in enumerate(sorted(sfx,key=lambda x:x[1])):
    d=min(DUR[f],120-t)
    for k,e in enumerate(lanes):
        if e<=t: lanes[k]=t+d;break
    else: k=len(lanes);lanes.append(t+d)
    au+=f'<audio id="s{n}" src="assets/sfx/{f}.mp3" data-start="{t:.2f}" data-duration="{d}" data-volume="{v*.8:.2f}" data-track-index="{10+k}"></audio>\n'
hosts=''.join(f'<div id="{i}" data-composition-id="{i}" data-composition-src="compositions/{i}.html" data-start="{a}" data-duration="{d}" data-width="1920" data-height="1080" data-track-index="{tr.get(i,2)}" data-track-kind="{"captions" if i=="captions" else "graphics"}" style="position:absolute;inset:0;z-index:{z}"></div>\n' for i,a,d,z in H)
open(OUT+'index.html','w').write(f'''<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=1920, height=1080"><title>A day with Stephen</title>
<script src="lib/gsap.min.js"></script><script src="lib/three.global.js"></script>
<link rel="stylesheet" href="assets/app.css"><link rel="stylesheet" href="assets/film.css"></head>
<body><div id="root" data-composition-id="main" data-start="0" data-duration="120" data-width="1920" data-height="1080">
{hosts}{au}</div>
<script>const tl=gsap.timeline({{paused:true}});tl.to({{}},{{duration:120}},0);window.__timelines=window.__timelines||{{}};window.__timelines["main"]=tl;</script>
</body></html>''')
