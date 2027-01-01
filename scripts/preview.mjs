import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const dir=fileURLToPath(new URL('../',import.meta.url));
const atlas=fs.readFileSync(path.join(dir,'assets/cat.png')).toString('base64');
const source=fs.readFileSync(path.join(dir,'lib/pet.js'),'utf8').split('export function mountPet')[0];
const page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>k喵 · 动作预览</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;font:15px/1.65 "Microsoft Yahei",sans-serif;background:radial-gradient(ellipse at top,#fffdf6,#fbebe8);color:#56374a}
main{width:min(520px,97%);margin:15px auto;text-align:center}
h1{font:bold 36px Georgia,serif;margin:0;letter-spacing:.06em} small{color:#966778;letter-spacing:.15em}
#stage{position:relative;margin:24px auto 10px;width:min(90%,358px);background:#fffcf8;border:1px solid #fff;border-radius:48% 48% 20px 20px;padding:34px 14px 18px;box-shadow:0 14px 55px #8e49671c}
#cat{display:block;border:0;margin:auto;aspect-ratio:1;width:min(100%,284px);background:url(data:image/png;base64,${atlas}) 0 0/400% 400% no-repeat;cursor:pointer;filter:drop-shadow(0 8px 5px #45223718)}
#status{display:block;color:#8d526a;margin-top:8px}
nav{margin:22px auto;display:flex;gap:7px;justify-content:center;flex-wrap:wrap}
nav button{font:inherit;padding:8px 18px;border:1px solid #dfc4cd;border-radius:22px;cursor:pointer;background:#fffcf6;color:#794861}
nav button[aria-pressed=true]{color:white;background:#974360;border-color:#974360}
#bg{font:inherit;cursor:pointer;background:none;border:0;color:#9e6177;text-decoration:underline;text-underline-offset:4px}
body.night{background:#211e2c;color:#fff3f7}.night #stage{background:#383040;border-color:#524854}
.night #status,.night small,.night #bg{color:#ffcfe3}
@media(max-width:400px){nav button{padding:8px 12px}}
</style><main><h1>k喵</h1><small>故事管理 · 动作预览</small><div id="stage"><button id="cat" aria-label="点击切换动作"></button><span id="status"></span></div>
<nav><button>待机</button><button>翻书</button><button>写字</button><button>庆祝</button></nav><button id="bg">切换背景</button></main>
<script>
${source}
const cat=document.querySelector('#cat'),buttons=[...document.querySelectorAll('nav button')];
let timer,mode=0;
function play(k){
    clearTimeout(timer); mode=k;
    const a=Object.values(reels)[k];
    document.querySelector('#status').textContent=['等你回来','正在查找往事','正在整理记录','本轮已保存'][k];
    buttons.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===k)));
    function frame(i){
        const [p,t]=a[i];
        cat.style.backgroundPosition=(p%4*100/3)+'% '+(Math.floor(p/4)*100/3)+'%';
        timer=setTimeout(()=>frame((i+1)%a.length),t);
    }
    frame(0);
}
buttons.forEach((b,i)=>b.onclick=()=>play(i));cat.onclick=()=>play((mode+1)%4);
document.querySelector('#bg').onclick=()=>document.body.classList.toggle('night');play(0);
</script></html>`;
fs.writeFileSync(process.argv[2]||'k喵动画预览.html',page);
