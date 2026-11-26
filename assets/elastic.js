const surface = document.querySelector('#surface');
const canvas = document.querySelector('#elastic');
const form = document.querySelector('#surface-controls');
const toggle = document.querySelector('#toggle-effect');
const status = document.querySelector('#surface-status');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const pointerSupport = matchMedia('(any-hover: hover) and (any-pointer: fine)');

const vertex = `
attribute vec2 position;
varying vec2 uv;
void main(){uv=(position+1.0)*.5;gl_Position=vec4(position,0.0,1.0);}
`;

const shared = `
precision highp float;
varying vec2 uv;
uniform vec2 cursor, dimensions;
uniform float radius, envelope;
float gaussian(vec2 p){
  vec2 delta=(p-cursor)*dimensions/max(radius,1.0);
  return exp(-3.0*dot(delta,delta));
}
float edge(vec2 p){
  vec2 d=min(p,1.0-p);
  return smoothstep(0.0,.13,d.x)*smoothstep(0.0,.13,d.y);
}
float heightAt(sampler2D tex, vec2 p) {
  vec2 value = texture2D(tex,p).rg;
  return dot(value, vec2(0.996108949,0.003891051));
}
vec4 packHeight(float height){
  float n=floor(clamp(height,0.0,1.0)*65535.0+.5);
  return vec4(floor(n/256.0)/255.0,mod(n,256.0)/255.0,0.,1.);
}
`;

const compute = shared + `
uniform sampler2D previous;
uniform vec2 stepUV;
uniform float decay, mixRate, inject;
void main(){
  float current=heightAt(previous,uv);
  float near=(heightAt(previous,uv+vec2(stepUV.x,0.))
    +heightAt(previous,uv-vec2(stepUV.x,0.))
    +heightAt(previous,uv+vec2(0.,stepUV.y))
    +heightAt(previous,uv-vec2(0.,stepUV.y)))*.25;
  vec2 offset=(uv-cursor)*dimensions/max(radius,1.0);
  float local=1.0-smoothstep(1.0,1.75,length(offset));
  float retained=max(0.0,mix(current,near,mixRate)*decay-.00002);
  float pressed=gaussian(uv)*edge(uv)*envelope;
  gl_FragColor=packHeight(mix(retained*local,pressed,inject));
}
`;

const present = shared + `
uniform sampler2D paper, field;
uniform vec2 pixel, sampleStep, lighting;
uniform float amount, light, analytic;
float height(vec2 p){
  if(analytic>.5) return gaussian(p)*edge(p)*envelope;
  return heightAt(field,p);
}
void main(){
  vec2 d=vec2(
    height(uv-vec2(sampleStep.x,0.))-height(uv+vec2(sampleStep.x,0.)),
    height(uv-vec2(0.,sampleStep.y))-height(uv+vec2(0.,sampleStep.y))
  );
  vec2 slope=d*radius*pixel/(2.0*sampleStep);
  vec2 displaced=clamp(uv + amount*pixel*slope*.86,0.0,1.0);
  vec3 rgb=texture2D(paper,displaced).rgb;
  vec3 normal=normalize(vec3(slope*amount*.073,1.0));
  float brightness=dot(normal.xy,lighting)*light;
  gl_FragColor=vec4(clamp(rgb + brightness*(.72-.25*rgb),0.0,1.0),1.0);
}
`;

function createEngine(gl) {
  const vertexShader = compile(gl.VERTEX_SHADER, vertex);
  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw Error(gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  function createProgram(source) {
    const program = gl.createProgram();
    const fragmentShader = compile(gl.FRAGMENT_SHADER, source);
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.deleteShader(fragmentShader);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    const uniforms = new Map();
    for (let index = 0; index < count; index++) {
      const { name, type } = gl.getActiveUniform(program, index);
      uniforms.set(name, [gl.getUniformLocation(program, name), type]);
    }
    return {program, attribute: gl.getAttribLocation(program, 'position'), uniforms};
  }

  const simulate = createProgram(compute);
  const display = createProgram(present);
  gl.deleteShader(vertexShader);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
  gl.disable(gl.DITHER);

  function draw(p, values) {
    gl.useProgram(p.program);
    gl.enableVertexAttribArray(p.attribute);
    gl.vertexAttribPointer(p.attribute, 2, gl.FLOAT, false, 0, 0);
    for (const [name, [location, type]] of p.uniforms) {
      const value = values[name];
      if (type === gl.FLOAT_VEC2) gl.uniform2fv(location, value);
      else if (type === gl.SAMPLER_2D) gl.uniform1i(location, value);
      else gl.uniform1f(location, value);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function texture(filter) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  const paper = texture(gl.LINEAR);
  let fields = [];
  let resolution = 0;
  let index = 0;

  function clear() {
    gl.clearColor(0,0,0,1);
    for (const {framebuffer} of fields) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  }

  function prepare(size) {
    if (resolution === size) return;
    for (const {framebuffer, map} of fields) {
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(map);
    }
    fields = Array.from({length: 2}, () => {
      const map = texture(gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const framebuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, map, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw Error('A szimulációs textúra előkészítése sikertelen.');
      }
      return {map, framebuffer};
    });
    resolution = size;
    index = 0;
    clear();
  }

  function upload(source) {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, paper);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }

  function render(settings, dimensions, cursor, envelope, dt) {
    const {mode,amplitude,radius,relaxation,diffusion,light,angle,direction} = settings;
    const analytic = mode === 'analytic';
    const fine = mode === 'fine';
    const radiusPx = Math.min(radius, dimensions[0]*.33, dimensions[1]*.45);
    const size = analytic ? 1 : fine ? 128 : 256;
    prepare(size);
    gl.activeTexture(gl.TEXTURE1);
    if (!analytic) {
      gl.viewport(0,0,size,size);
      gl.bindTexture(gl.TEXTURE_2D,fields[index].map);
      gl.bindFramebuffer(gl.FRAMEBUFFER,fields[1-index].framebuffer);
      draw(simulate,{previous:1, cursor, dimensions, radius:radiusPx, envelope,
        stepUV:[1/size,1/size], decay:Math.pow(0.5,dt/relaxation),
        mixRate:1-Math.exp(-19*diffusion*dt), inject:envelope > 0.015 ? 1-Math.exp(-18*dt) : 0});
      index = 1-index;
    }
    gl.bindTexture(gl.TEXTURE_2D,fields[index].map);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D,paper);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.viewport(0,0,canvas.width,canvas.height);
    const pixel = dimensions.map(d => 1/d);
    const sampleStep = analytic ? pixel.map(d => d*2) : [2/size,2/size];
    const theta = angle * Math.PI / 180;
    draw(display,{paper:0, field:1, cursor, dimensions, radius:radiusPx, envelope, pixel, sampleStep,
      lighting:[Math.cos(theta),Math.sin(theta)], amount:direction*amplitude*(fine ? .53 : 1),
      light:light*(fine ? .67 : 1), analytic:analytic ? 1 : 0});
  }

  return {upload,render,clear};
}

const paper = document.createElement('canvas');
const context = paper.getContext('2d');
const palette = getComputedStyle(surface);
const color = key => palette.getPropertyValue('--'+key).trim();
let engine;
let frameId = 0;
let last = 0;
let end = 0;
let settings;
let enabled = true;
let dimensions = [1,1];
let cursor = [.5,.5];
let target = [.5,.5];
let strength = 0;
let pending = 0;

function readSettings() {
  settings = Object.fromEntries([...new FormData(form)].map(([name, value]) =>
    [name, name === 'mode' ? value : Number(value)]));
  for (const range of form.querySelectorAll('input[type=range]')) {
    form.querySelector(`output[for="${range.id}"]`).value = `${range.value} ${range.dataset.unit}`.trim();
  }
}

function paint(w,h) {
  context.fillStyle = color('sheet');
  context.fillRect(0,0,w,h);
  context.fillStyle = color('rule');
  for (let y=25; y<h; y+=26) context.fillRect(0,y,w,1);
  context.fillStyle = color('margin');
  context.fillRect(w*.13,0,1.3,h);
  function note(x,y,wd,ht,rotation,fill,shadow) {
    context.save();
    context.translate(w*x,h*y);
    context.rotate(rotation*Math.PI/180);
    if (shadow) {
      context.shadowColor = '#3c2b1b45';
      context.shadowOffsetX = 2;
      context.shadowOffsetY = 4;
    }
    context.fillStyle = fill;
    context.fillRect(-w*wd/2,-h*ht/2,w*wd,h*ht);
    context.restore();
  }
  note(.74,.43,.32,.38,7,color('pink'),true);
  note(.765,.69,.33,.32,-7,color('green'),true);
  note(.75,.18,.14,.08,-8,'#dbd8ac',false);
}

function resize() {
  const {width,height} = surface.getBoundingClientRect();
  dimensions = [Math.max(1,Math.round(width)),Math.max(1,Math.round(height))];
  const density = Math.min(window.devicePixelRatio || 1, 1.5, 1400/dimensions[0]);
  [paper.width,paper.height] = dimensions;
  canvas.width = Math.max(1,Math.round(dimensions[0]*density));
  canvas.height = Math.max(1,Math.round(dimensions[1]*density));
  paint(...dimensions);
  engine.upload(paper);
  engine.clear();
  engine.render(settings,dimensions,cursor,0,.016);
}

function schedule() {
  if (!frameId && !document.hidden && enabled && !motion.matches && pointerSupport.matches) {
    frameId = requestAnimationFrame(tick);
  }
}

function tick(now) {
  frameId = 0;
  const dt = last ? Math.min(.045,(now-last)/1000) : 1/60;
  last = now;
  const easing = 1-Math.exp(-26*dt);
  cursor = cursor.map((c,index) => c+(target[index]-c)*easing);
  strength = Math.max(pending, strength*Math.pow(.5,dt/settings.relaxation));
  pending = 0;
  if (now > end || (strength < .008 && end-now < 350)) {
    engine.clear();
    engine.render(settings,dimensions,cursor,0,dt);
    strength = 0;
    last = 0;
    surface.dataset.rendering = 'false';
    return;
  }
  surface.dataset.rendering = 'true';
  engine.render(settings,dimensions,cursor,strength,dt);
  schedule();
}

function stop() {
  cancelAnimationFrame(frameId);
  frameId = 0;
  strength = pending = last = end = 0;
  surface.dataset.rendering = 'false';
  engine?.clear();
}

function preferences() {
  const available = enabled && !motion.matches && pointerSupport.matches;
  stop();
  toggle.setAttribute('aria-pressed', String(available));
  toggle.disabled = motion.matches || !pointerSupport.matches || !engine;
  toggle.textContent = available ? 'Effektus bekapcsolva' : 'Effektus kikapcsolva';
  canvas.classList.toggle('active', Boolean(engine && available));
  status.textContent = !engine ? 'Statikus nézet · WebGL nem elérhető'
    : motion.matches ? 'Statikus nézet · csökkentett mozgás'
    : !pointerSupport.matches ? 'Statikus nézet · érintőképernyő'
    : available ? 'Interaktív nézet · egérrel kipróbálható' : 'Statikus nézet · effektus kikapcsolva';
  if (engine && available) resize();
}

function move(event, entering) {
  if (!enabled || motion.matches || !pointerSupport.matches || event.pointerType === 'touch') return;
  const {left,top,width,height}=surface.getBoundingClientRect();
  const point=[(event.clientX-left)/width,1-(event.clientY-top)/height];
  const dx=(point[0]-target[0])*width;
  const dy=(point[1]-target[1])*height;
  target=point;
  if (entering || !frameId) cursor=[...point];
  pending = Math.max(pending, entering ? .52 : Math.min(1,.24+Math.hypot(dx,dy)*.035));
  end = performance.now()+Math.min(4800,settings.relaxation*7800+480);
  schedule();
}

try {
  const gl = canvas.getContext('webgl', {
    alpha:false, antialias:false, depth:false, stencil:false, preserveDrawingBuffer:true,
  });
  if (!gl) throw Error('WebGL unavailable');
  engine = createEngine(gl);
  readSettings();
  form.hidden = false;
  preferences();
  new ResizeObserver(() => {if (canvas.classList.contains('active')) resize();}).observe(surface);
  form.addEventListener('input', () => {
    const previous = settings.mode;
    readSettings();
    if (previous !== settings.mode && canvas.classList.contains('active')) {
      stop();
      engine.render(settings,dimensions,cursor,0,.016);
    }
  });
  form.addEventListener('reset', () => {
    requestAnimationFrame(() => {enabled=true;readSettings();preferences();});
  });
  toggle.addEventListener('click', () => {enabled=!enabled;preferences();});
  motion.addEventListener('change', preferences);
  pointerSupport.addEventListener('change', preferences);
  surface.addEventListener('pointerenter', event => move(event,true));
  surface.addEventListener('pointermove', event => move(event,false));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else if (canvas.classList.contains('active')) resize();
  });
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    stop();
    canvas.classList.remove('active');
    toggle.disabled = true;
    status.textContent = 'Statikus nézet · WebGL-kapcsolat megszakadt';
  });
  canvas.addEventListener('webglcontextrestored', () => {
    try {engine = createEngine(gl);preferences();}
    catch {engine = undefined;preferences();}
  });
} catch {
  engine = undefined;
  preferences();
}
