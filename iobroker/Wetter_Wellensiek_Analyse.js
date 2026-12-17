const astro=require('suncalc');
const base='0_userdata.0.wetterplus.', ow='openweathermap.0.forecast.', wx='mqtt.0.weather.';
const read=async id=>(await getStateAsync(id))?.val;
const put=(key,v)=>setStateChangedAsync(base+key,v,true);
const H=3600000;
const day=t=>new Date(t).toDateString();
const minute=t=>new Date(t).toTimeString().slice(0,5);
const fmt=t=>new Date(t).toLocaleString('de-DE',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
const safe=async f=>{try{await f()}catch(e){log('Wetterplus '+f.name+' '+e.message,'warn')}};
async function sky(){
 const now=Date.now(),date=new Date(),pos=getObject('system.config').common;
 const times=astro.getTimes(date,Number(pos.latitude),Number(pos.longitude));
 const a=+times.sunrise,b=+times.sunset;
 const m=astro.getMoonIllumination(date),idx=Math.round(m.phase*8)%8;
 await put('moon',['🌑 Neumond','🌒 Zunehmende Sichel','🌓 Erstes Viertel','🌔 Zunehmender Mond','🌕 Vollmond','🌖 Abnehmender Mond','🌗 Letztes Viertel','🌘 Abnehmende Sichel'][idx]+' · '+Math.round(100*m.fraction)+' %');
 await put('astroRise',a);await put('astroSet',b);
 const duration=Math.round((b-a)/60000);
 await put('daylight',Math.floor(duration/60)+' h '+String(duration%60).padStart(2,'0')+' min');
 await put('progress',Math.round(Math.max(0,Math.min(1,(now-a)/(b-a)))*1000)/10);
 const stamp=Date.parse(await read(wx+'dateTime'));
 if(Math.abs(now-stamp)<120000){
  const rad=await read(wx+'radiation'),ref=await read(wx+'maxSolarRad');
  if(Number.isFinite(rad)&&Number.isFinite(ref))await setStateAsync(base+'sun',now>a&&now<b&&rad>=Math.max(120,0.75*ref)?1:0,true);
 }
}
async function warnings(){
 const res=await httpGetAsync('https://www.dwd.de/DWD/warnungen/warnapp/json/warnings.json',{timeout:15000});
 const data=JSON.parse(res.data.slice(res.data.indexOf('{'),res.data.lastIndexOf('}')+1));
 if(!data.time||!data.warnings||!data.vorabInformation)throw Error('DWD-Format');
 const list=[...(data.warnings['105711000']||[]),...(data.vorabInformation['105711000']||[])].filter(x=>x.end>Date.now()).sort((a,b)=>b.level-a.level);
 const line=list.map(x=>x.event+' · '+fmt(x.start)+' – '+fmt(x.end)).join('  |  ')||'Keine Warnung gemeldet';
 await put('dwd',[data.time,list.length?Math.max(1,...list.map(x=>x.level||1)):0,line].join(';'));
}
async function forecast(){
 const now=Date.now();
 const old=JSON.parse(await read(base+'cache')||'{}');
 const stamp=Date.parse(await read(wx+'dateTime'));
 const local=await Promise.all(['outTemp','outHumidity','windSpeed'].map(k=>read(wx+k)));
 const pending=old.pending||{};
 for(const [k,v] of Object.entries(pending)){
  if(now>Number(k)+6*60000){delete pending[k];continue}
  if(stamp>=Number(k)&&stamp-Number(k)<5*60000&&Math.abs(now-stamp)<120000&&local.every(Number.isFinite)){
   await put('match',[v[0],k,stamp,v[1],local[0],v[2],local[1],v[3],local[2]*3.6].join(';'));delete pending[k];
  }
 }
 const tag=await getStateAsync(ow+'period39.date');
 if(!tag||now-tag.ts<15000)return;
 if(old.tag!==tag.ts){
  const rows=[];
  for(let i=0;i<40;i++){
   const states=await Promise.all(['date','temperature','humidity','windSpeed','pop','temperatureMin','precipitation','windDirection'].map(k=>getStateAsync(ow+'period'+i+'.'+k)));
   if(states.some(s=>!s||!Number.isFinite(s.val)||s.q||Math.abs(s.ts-tag.ts)>60000))return;
   const [t,temp,hum,wind,pop,min,rain,dir]=states.map(s=>s.val);
   rows.push([t,temp,hum,wind*3.6,Math.round(pop*100),min,rain,dir]);
  }
  if(rows.some((r,i)=>i&&r[0]-rows[i-1][0]!==3*H))return;
  old.rows=rows;old.tag=tag.ts;
  await put('issue',JSON.stringify({issued:tag.ts,rows}));
  for(let i=0;i<8;i++)await put('p'+i,rows[i].join(';'));
  for(let i=0;i<5;i++){
   const t=await read(ow+'day'+i+'.date'),set=rows.filter(r=>day(r[0])===day(t));
   if(set.length)await put('d'+i,[t,Math.max(...set.map(r=>r[4]))].join(';'));
  }
  for(const [t,temp,hum,wind] of rows)if(t-tag.ts>=2*H&&t-tag.ts<=6*H)pending[t]=[tag.ts,temp,hum,wind];
 }
 old.pending=pending;
 await put('cache',JSON.stringify(old));
 const vals=old.rows.filter(r=>r[0]>=now&&r[0]<=now+24*H).map(r=>r[5]);
 if(now-tag.ts>90*60000||Math.abs(now-stamp)>180000||!vals.length||!Number.isFinite(local[0]))await put('frost','3;Daten prüfen');
 else{
  const min=Math.min(local[0],...vals);
  const level=min<=0?2:min<=3?1:0;
  await put('frost',level+';'+['Kein Frost erwartet','Bodenfrost möglich','Luftfrost möglich'][level]+' · '+min.toFixed(1)+' °C');
 }
}
async function rose(){
 const now=Date.now(),mid=new Date().setHours(0,0,0,0);
 const history=k=>new Promise((resolve,reject)=>getHistory('influxdb.0',{id:wx+k,start:mid-3*H,end:now,aggregate:'none',count:20000,limit:20000,ignoreNull:true},(err,data)=>err?reject(Error(String(err))):resolve(data.filter(x=>x.val!=null).sort((a,b)=>a.ts-b.ts))));
 const [dir,speed,times]=await Promise.all(['windDir','windSpeed','dateTime'].map(history));
 const bins=Array.from({length:16},()=>[0,0,0,0]);
 let n=0,calm=0,i=0,j=0;
 for(const t of times){
  if(t.ts<mid||t.ts>now)continue;
  while(i+1<dir.length&&dir[i+1].ts<=t.ts+2500)i++;
  while(j+1<speed.length&&speed[j+1].ts<=t.ts+2500)j++;
  if(!dir[i]||!speed[j]||dir[i].ts>t.ts+2500||speed[j].ts>t.ts+2500)continue;
  const v=Number(speed[j].val)*3.6,k=Math.round(Number(dir[i].val)/22.5)%16;
  if(!Number.isFinite(v)||!bins[k])continue;
  n++;if(v<1)calm++;else bins[k][v<5?0:v<10?1:v<20?2:3]++;
 }
 if(!n)throw Error('Keine Winddaten');
 const bearing=Number(await read(wx+'windDir')),velocity=Number(await read(wx+'windSpeed'))*3.6;
 const colors=['#57d3ca','#5ca6ff','#ffbf62','#f97682'];
 const max=Math.max(10,Math.ceil(Math.max(...bins.map(x=>x.reduce((a,b)=>a+b,0)))*100/n/10)*10);
 const pt=(a,r)=>[202+r*Math.sin(a*Math.PI/180),182-r*Math.cos(a*Math.PI/180)].map(x=>x.toFixed(2)).join(',');
 let svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 370" font-family="sans-serif" fill="#abb6c9" font-size="15">';
 function text(x,y,s,c='#b9c5d6',sz=15,align='start'){svg+='<text x="'+x+'" y="'+y+'" font-size="'+sz+'" fill="'+c+'" text-anchor="'+align+'">'+String(s).replace(/</g,'&lt;')+'</text>'}
 for(let r=34;r<=136;r+=34)svg+='<circle cx="202" cy="182" r="'+r+'" fill="none" stroke="#424c5d"/>';
 bins.forEach((b,k)=>{
  const a=k*22.5,xy=pt(a,161).split(',');
  svg+='<path d="M202,182 L'+pt(a,136)+'" stroke="#394454"/>';
  text(xy[0],Number(xy[1])+5,'N NNO NO ONO O OSO SO SSO S SSW SW WSW W WNW NW NNW'.split(' ')[k],k%4?'#96a5b8':'#e0e6f0',k%4?13:18,'middle');
  let r=0;
  b.forEach((cnt,l)=>{if(cnt){let z=r+136*100*cnt/n/max;svg+='<path fill="'+colors[l]+'" d="M'+pt(a-9,r)+' L'+pt(a-9,z)+' L'+pt(a+9,z)+' L'+pt(a+9,r)+'Z"/>';r=z}});
 });
 const fresh=Math.abs(now-Date.parse(await read(wx+'dateTime')))<180000;
 if(fresh&&velocity>=1)svg+='<path d="M202 182 L'+pt(bearing,131)+'" stroke="#ff727d" stroke-width="3"/><path d="M'+pt(bearing,145)+' L'+pt(bearing-4,122)+' L'+pt(bearing+4,122)+'Z" fill="#ff727d"/>';
 text(410,40,'Aktuell · Wind aus','#abb6c9',17);
 text(410,79,!fresh?'Veraltet':velocity<1?'Windstill':Math.round(bearing)+'° · '+velocity.toFixed(1).replace('.',',')+' km/h','#ff858d',23);
 colors.forEach((color,k)=>{svg+='<rect x="410" y="'+(112+32*k)+'" width="18" height="13" rx="3" fill="'+color+'"/>';text(442,124+32*k,['1 bis < 5','5 bis < 10','10 bis < 20','ab 20'][k]+' km/h')});
 text(410,265,'Windstill (< 1 km/h) · '+Math.round(calm/n*100)+' %');
 text(410,295,'Außenring · '+max+' %');
 text(410,325,n+' Messungen · '+minute(now));
 await writeFileAsync('0_userdata.0','wellensiek-windrose.svg',Buffer.from(svg+'</svg>'));
 await put('rose',now);
}
async function curve(){
 const end=Date.now(),start=end-24*H;
 const state=JSON.parse(await read(base+'cache')||'{}');
 if(!state.rows||end-state.tag>90*60000)return;
 const hist=await new Promise((ok,fail)=>getHistory('influxdb.0',{id:wx+'outTemp',start,end,aggregate:'average',step:600000,ignoreNull:true},(e,a)=>e?fail(Error(String(e))):ok(a.filter(x=>x.ts>=start&&x.ts<=end&&Number.isFinite(x.val)).map(x=>[x.ts,x.val]))));
 const future=state.rows.filter(x=>x[0]>end&&x[0]<=end+24*H);
 if(!hist.length||!future.length)return;
 const all=hist.concat(future).map(x=>x[1]),lo=Math.floor(Math.min(...all))-1,hi=Math.ceil(Math.max(...all))+1;
 const X=t=>58+(t-start)/H*23,Y=v=>212-172*(v-lo)/(hi-lo);
 let svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1192 256" font-family="sans-serif" font-size="15" fill="#b5bfd1">';
 function line(x,y,a,b){svg+='<path stroke="#38414d" d="M'+x+' '+y+' L'+a+' '+b+'"/>'}
 for(let v=lo;v<=hi;v+=Math.ceil((hi-lo)/5)){
  line(58,Y(v),1162,Y(v));svg+='<text x="50" y="'+(Y(v)+5)+'" text-anchor="end">'+v+' °C</text>';
 }
 for(let i=-21;i<=21;i+=3){
  const t=end+i*H,x=X(t);line(x,40,x,212);svg+='<text x="'+x+'" y="238" text-anchor="middle">'+(i===0?'Jetzt':minute(t))+'</text>';
 }
 svg+='<text x="58" y="21" fill="#ffa55c">Station · letzte 24 Stunden</text><text x="640" y="21" fill="#68b7ff">OpenWeatherMap · nächste 24 Stunden</text>';
 function path(points,dash,color){
  let d='',prev=0;
  for(const [t,v] of points){
   d+=(prev&&(dash||t-prev<45*60000)?'L':'M')+X(t).toFixed(1)+' '+Y(v).toFixed(1)+' ';prev=t;
   if(dash)svg+='<circle cx="'+X(t)+'" cy="'+Y(v)+'" r="3" fill="'+color+'"/>';
  }
  svg+='<path stroke="'+color+'" stroke-width="2" fill="none" stroke-linejoin="round" stroke-dasharray="'+(dash?'7 5':'none')+'" d="'+d+'"/>';
 }
 path(hist,false,'#ffa55c');
 if(Math.abs(end-Date.parse(await read(wx+'dateTime')))<180000)future.unshift([end,await read(wx+'outTemp')]);
 path(future,true,'#68b7ff');
 await writeFileAsync('0_userdata.0','wellensiek-prognose.svg',Buffer.from(svg+'</svg>'));
}
async function tick(){await safe(sky);await safe(forecast)}
async function charts(){await safe(rose);await safe(curve)}
tick().then(charts);safe(warnings);schedule('* * * * *',tick);schedule('*/5 * * * *',()=>safe(warnings));schedule('*/2 * * * *',charts);
