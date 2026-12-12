const {chromium}=require('playwright');const S='/tmp/';
(async()=>{const b=await chromium.launch();
for(const [name,w,h] of [['portrait',390,844],['landscape',844,390]]){
const c=await b.newContext({viewport:{width:w,height:h},hasTouch:true,isMobile:true});const t=await c.newPage();const errs=[];
t.on('pageerror',e=>errs.push(e.message));
await t.goto('http://localhost:8123/index.html');await t.waitForFunction(()=>window.__jd&&window.__jd.cur.routes.length>0);
await t.evaluate(()=>{__jd.cur.progress.settings.driveMode='free';__jd.startRoute(0)});await t.waitForTimeout(400);
const box=async s=>t.locator(s).boundingBox();
const pad=await box('[data-ctl=steer-pad]'),acc=await box('[data-ctl=pedal-accel]'),br=await box('[data-ctl=pedal-brake]');
const info={name,joyLeftBottom:pad.x<w*0.35&&pad.y+pad.height>h*0.7,pedalsRightBottom:acc.x>w*0.6&&br.y+br.height>h*0.85,accelAboveBrake:acc.y<br.y,
 pad:[pad.x|0,pad.y|0,pad.width|0],acc:[acc.x|0,acc.y|0],br:[br.x|0,br.y|0]};
const cdp=await c.newCDPSession(t);const tp=(type,pts)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:pts});
const pc={x:pad.x+pad.width/2,y:pad.y+pad.height/2},ac={x:acc.x+acc.width/2,y:acc.y+acc.height/2};
await tp('touchStart',[{x:ac.x,y:ac.y,id:0},{x:pc.x,y:pc.y,id:1}]);
await tp('touchMove',[{x:ac.x,y:ac.y,id:0},{x:pc.x+50,y:pc.y,id:1}]);await t.waitForTimeout(1200);
info.held=await t.evaluate(()=>({thr:__jd.controls.state.throttle,steer:+__jd.controls.state.steer.toFixed(2)}));
await t.screenshot({path:S+'th-'+name+'.png'});
await tp('touchEnd',[]);await t.waitForTimeout(100);
info.released=await t.evaluate(()=>({thr:__jd.controls.state.throttle,steer:__jd.controls.state.steer}));info.errs=errs;
console.log(JSON.stringify(info));await c.close();}
await b.close()})();
