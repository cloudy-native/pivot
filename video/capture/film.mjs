import { writeFileSync, mkdirSync } from "node:fs";
import { launch, openDemo, project, after } from "./doc-demo.mjs";
const OUT=process.env.OUT; mkdirSync(OUT,{recursive:true});
const b=await launch(); const p=await openDemo(b,{viewport:{width:1280,height:720}});
p.setDefaultTimeout(6000);
let css=false;
async function grab(name){
  await p.waitForTimeout(250);
  const r=await p.evaluate(()=>{
    for(const e of document.querySelectorAll('input')) {e.setAttribute('value',e.value); e.type==='checkbox'&&(e.checked?e.setAttribute('checked',''):e.removeAttribute('checked'))}
    for(const e of document.querySelectorAll('textarea')) e.textContent=e.value;
    for(const s of document.querySelectorAll('select')) [...s.options].forEach(o=>o.selected?o.setAttribute('selected',''):o.removeAttribute('selected'));
    const css=[...document.styleSheets].map(s=>[...s.cssRules].map(r=>r.cssText).join('\n')).join('\n');
    return {html:document.querySelector('.ws').outerHTML,css};
  });
  writeFileSync(OUT+name+'.html',r.html); if(!css){writeFileSync(OUT+'app.css',r.css);css=true}
  await p.screenshot({path:OUT+name+'.png'}); console.log(name,r.html.length);
}
const G=(patch)=>after(p,{change:{issues:{"GLASS-3":{updatedAt:"@0",...patch}}}});
const pr=(state,checks)=>({change:{},add:{refs:[{id:"r1",issueId:"#GLASS-3",kind:"pr",url:"https://github.com/you/slowglass/pull/42",title:"Fade Freeze out over 20 ms",sessionId:null,createdAt:"@-0.2",pr:{state,checks}}]}});
const D=(...ev)=>["Test: the release fades over 20 ms","Renders match the reference","No click on headphones"].map((text,i)=>({text,evidence:ev[i]??null}));
const only=process.argv.slice(2);
await p.click('.start button:has-text("Hide")').catch(()=>{});
await project(p,"Slowglass","Board"); await grab("a0");
await G({status:"doing"}); await grab("a1");
await p.click(".navtoggle");
const U=process.env.PIVOT_URL;
const E1="CI run 418: all 96 tests pass",E2="Null test: -92 dB against the reference",E3="Listened twice on headphones. No click.";
const reopen=async()=>{ await p.goto(U+"p/GLASS/board"); await p.click('.bcard:has-text("Freeze clicks")'); await p.waitForSelector('.panel .comments li'); };
await after(p,pr("open","running")); await reopen(); await grab("b0");
await after(p,pr("open","passed")); await reopen(); await grab("b1");
await after(p,pr("merged","passed")); await G({status:"verify"}); await reopen(); await grab("b2");
await G({doneWhen:D(E1)}); await reopen(); await grab("b3");
await G({doneWhen:D(E1,E2)}); await reopen(); await grab("b4");
await G({doneWhen:D(E1,E2,E3)}); await reopen(); await grab("b5");
await G({status:"done",doneWhen:D(E1,E2,E3)}); await reopen(); await grab("b6");
// c: one question
await p.goto(U); await p.click('button.navlink[aria-label="Home"]'); await p.waitForSelector('.ws');
const ask={status:"needs_you",needsWhere:"Decide",needsStep:"Two tails for Freeze are in `renders/`. Play A, then B. Which one is the default?",needsChoices:["A: Short and dark","B: Long and glassy"],updatedAt:"@0"};
await after(p,{change:{issues:{"GLASS-5":{status:"doing"}}}}); await grab("c0");
await after(p,{change:{issues:{"GLASS-4":ask}}}); await grab("c1");
await p.click('.answers button:has-text("Long and glassy")'); await p.waitForTimeout(200); await grab("c2");
// f: everything that needs you
const bus={status:"needs_you",needsWhere:"Decide",needsStep:"Is the rain cosy, or too much?",needsChoices:["Keep the rain","Too much"],updatedAt:"@0"};
const crumb={status:"needs_you",needsWhere:"iPhone",needsStep:"Start a bake and lock the phone. Does the alarm still ring?",updatedAt:"@0"};
const mac={status:"needs_you",needsWhere:"Mac",needsStep:"Load the plugin in Logic and hold a chord. Hear anything odd?",updatedAt:"@0"};
const grem={status:"needs_you",needsWhere:"Decide",needsStep:"Round up or down on a bill of 99.995?",needsChoices:["Up","Down"],updatedAt:"@0"};
await after(p,{change:{issues:{"GLASS-4":{status:"done"},"GLASS-5":mac,"BUS-1":bus,"CRUMB-1":crumb,"GREM-1":grem}}}); await grab("f0");
await p.click('.answers button:text-is("Keep the rain")'); await grab("f1");
await p.click('.answers button:text-is("Up")'); await grab("f2");
await p.click('li:has(.key:text-is("CRUMB-1")) button:has-text("Done my part")'); await grab("f3");
await p.click('li:has(.key:text-is("GLASS-5")) button:has-text("Done my part")'); await grab("f4");
await p.evaluate(()=>document.querySelector('.recent').scrollIntoView({block:'start'})); await p.screenshot({path:OUT+'g.png'});
await b.close();
