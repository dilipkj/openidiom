// Open Idiom: the dotted orb and page motion shared by the three Home directions.
(function(){
  const tau = Math.PI * 2;
  const {sin, cos, PI} = Math;
  const grids = new Map();
  function grid(n) {
    if(grids.has(n)) return grids.get(n);
    const points=[];
    for(let row=0; row<n; row++) {
      const lat = PI*((row+.5)/n-.5);
      const flat=cos(lat);
      const count=Math.round(2*n*flat);
      for(let k=0; k<count; k++){
        const index=points.length;
        points.push({lat,flat,y:sin(lat),angle:k/count*tau,
          u:(index*.618033989)%1,v:(index*.754877666)%1,rand:(index*.43857923)%1});
      }
    }
    grids.set(n,points);
    return points;
  }

  // x, y and dot size are expressed in radii, independent of the canvas size.
  function pose(state,p,t) {
    const {u,v,lat,y,flat,angle}=p;
    const breath = sin(t*1.55);
    if(state==='thinking'){
      const a=t*1.45+angle;
      const coil=lat*2+a*3-t*2.6;
      const width=.21*cos(coil);
      return [(.92+width)*cos(a),.53*sin(2*a)+.24*sin(coil),.022+.011*cos(coil-.8)];
    }
    if(state==='waiting'){
      const a=angle+.21*t;
      const tube=lat*2+.48*sin(t+a*3);
      const r=.83+.13*cos(tube)+.03*breath;
      return [r*cos(a),r*sin(a),.019+.01*sin(tube)];
    }
    if(state==='building'){
      const column=Math.floor(u*5);
      const level=[.49,.85,.62,1,.77][column];
      const height=1.72*level*(.93+.07*sin(t*3.3-column*1.25));
      return [(column-2)*.417+(.13*cos(angle)),.81-v*height,.019+.012*sin(angle)];
    }
    if(state==='done'){
      const first=u<.36;
      const q=first?u/.36:(u-.36)/.64;
      const nx=first?-.89+q*.61:-.28+q*1.21;
      const ny=first?.02+q*.61:.63-q*1.26;
      const ripple=.11*sin(angle)+.02*sin(u*8-t*2);
      return [nx+ripple,ny+ripple*(first?-1:1),.018+.011*cos(angle)];
    }
    if(state==='pointing' && u<.47){
      const q=u/.47;
      const r=.15+.07*sin(t*3)+.04*cos(angle);
      if(q>.66) return [.88+r*cos(tau*v),-.43+r*sin(tau*v),.018];
      return [-.5+q*2.08,.07+.17*sin(q*6)-q*.55+(.18-q*.21)*cos(angle),.012+.008*sin(v*tau+t*7)];
    }
    const a=angle+t*.49;
    const tilt=.32*sin(t*.64);
    const z=cos(a)*flat;
    let dx=sin(a)*flat;
    let dy=y*cos(tilt)-z*sin(tilt);
    const depth=y*sin(tilt)+z*cos(tilt);
    if(depth<=0) return [dx,dy,0];
    const dot=(.015+.025*depth+.009*dy+.006*dx)*Math.min(1,depth*14);
    const r=1+.018*breath+.032*sin(3*lat+2*a+1.6*t)*flat+.017*sin(6*dy-2*t);
    const x=(dx*.97+dy*.243)*r;
    const h=(dy*.97-dx*.243)*r;
    switch(state){
      case 'listening': {
        const pulse=.5+.5*cos(10*h-4*t);
        return [x*(.83+.16*pulse),h*1.05,dot*(.42+.81*pulse)];
      }
      case 'speaking': {
        const amplitude=.62+.2*sin(t*5)+.12*cos(t*8);
        const wave=.45+.76*Math.pow(.5+.5*cos(x*17+sin(t*4)*2),2)*amplitude;
        return [x*1.22,h*wave+.056*sin(t*7+6*x),dot];
      }
      case 'pointing': return [-.57+x*.52,.13+h*.52,dot*.92];
      case 'clarify': return [x*.86+Math.sign(x)*(.12+.05*breath),h*.86+.055*Math.sign(x)*sin(t*2),dot*1.1];
      default: return [x,h,dot];
    }
  }
  function draw(ctx,{x,y,radius,time,state='idle',from=state,progress=1,color,detail=33}){
    ctx.fillStyle=color;
    ctx.beginPath();
    const sizeScale=33/detail;
    for (const p of grid(detail)){
      let [dx,dy,r]=pose(state,p,time);
      if(progress<1 && from!==state){
        const prev=pose(from,p,time);
        const t=Math.min(1,Math.max(0,progress*1.22-p.rand*.22));
        const mix=t*t*(3-2*t);
        dx=prev[0]+(dx-prev[0])*mix;
        dy=prev[1]+(dy-prev[1])*mix;
        r=prev[2]+(r-prev[2])*mix;
      }
      if(r<=0)continue;
      const px=x+dx*radius,py=y+dy*radius,pr=r*radius*sizeScale;
      ctx.moveTo(px+pr,py);
      ctx.arc(px,py,pr,0,tau);
    }
    ctx.fill();
  }


  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  function start(root){
    let raf=0, n=0, orbs=[], px=[], rv=[], secs=[], stopped=false, scrolled=false;
    const onScroll=()=>{scrolled=true;};
    window.addEventListener('scroll',onScroll,{capture:true,passive:true});
    const t0=performance.now();
    function scan(){
      orbs=[...root.querySelectorAll('canvas[data-orb]')];
      px=[...root.querySelectorAll('[data-px]')];
      rv=[...root.querySelectorAll('[data-rv]')];
      secs=[...root.querySelectorAll('[data-st]')];
    }
    function paint(c,time,still){
      const box=c.getBoundingClientRect();
      if(!box.width||!box.height) return;
      const dpr=Math.min(2,window.devicePixelRatio||1);
      const w=Math.round(box.width*dpr),h=Math.round(box.height*dpr);
      if(c.width!==w||c.height!==h){c.width=w;c.height=h;}
      const state=c.dataset.state||'idle';
      const m=c._oi||(c._oi={state,from:state,at:-9});
      if(m.state!==state){m.from=m.state;m.state=state;m.at=time;}
      const progress=still?1:Math.min(1,(time-m.at)/.45);
      const ctx=c.getContext('2d');
      ctx.clearRect(0,0,w,h);
      const detail=box.width<46?9:box.width<155?15:box.width<420?33:41;
      draw(ctx,{x:w/2,y:h/2,radius:Math.min(w*.377,h*.418),state,from:m.from,progress,time,color:(window.OI.colors&&window.OI.colors[c.dataset.color||'sig'])||{sig:'#3157EC',rev:'#95B1FF'}[c.dataset.color||'sig']||c.dataset.color,detail});
    }
    function frame(now){
      if(stopped) return;
      if(n++%40===0) scan();
      const still=calm.matches;
      const time=still?2.4:(now-t0)/1000;
      const vh=window.innerHeight||800;
      for(const s of secs){
        const b=s.getBoundingClientRect();
        if(b.top<vh*.55&&b.bottom>vh*.45){
          for(const c of root.querySelectorAll('canvas[data-follow]')) c.dataset.state=s.dataset.st;
        }
      }
      for(const c of orbs){
        const b=c.getBoundingClientRect();
        if(b.bottom>-50&&b.top<vh+50) paint(c,time,still);
      }
      for(const el of px){
        if(still){el.style.transform='';continue;}
        const b=el.parentElement.getBoundingClientRect();
        const off=vh>1600?0:Math.max(-vh/2,Math.min(vh/2,b.top+b.height/2-vh/2))*parseFloat(el.dataset.px);
        el.style.transform='translate3d(0,'+off.toFixed(1)+'px,0)';
      }
      for(const el of rv){
        if(el._seen) continue;
        const b=el.getBoundingClientRect();
        if(still||b.top<vh*.9){
          if(!scrolled&&!el._hid) continue;
          el._seen=true;
          if(el._hid){el.style.transition='opacity .7s ease, transform .7s cubic-bezier(.2,.7,.2,1)';el.style.opacity='';el.style.transform='';}
        } else if(scrolled&&!el._hid){el._hid=true;el.style.opacity='0';el.style.transform='translateY(28px)';}
      }
      raf=requestAnimationFrame(frame);
    }
    raf=requestAnimationFrame(frame);
    return ()=>{stopped=true;cancelAnimationFrame(raf);window.removeEventListener('scroll',onScroll,{capture:true});};
  }
  window.OI={start,draw,pose,colors:null};
})();
