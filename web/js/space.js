// Metres, Y up. The front elevation is shared with the 2D editor.
import * as T from '../vendor/three.js';
import { S, send } from './state.js';
import { clamp, emit } from './util.js';

const V = T.Vector3;
const up = new V(0, 1, 0);
const steel = 0x474c55,
  black = 0x181a20;
const solid = (color, metalness = 0.2) => new T.MeshStandardMaterial({ color, metalness, roughness: 0.48 });
const lit = (color) => new T.MeshBasicMaterial({ color });
function mesh(group, geo, mat, x, y, z) {
  const o = new T.Mesh(geo, typeof mat === 'number' ? solid(mat) : mat);
  o.position.set(x, y, z);
  o.castShadow = o.receiveShadow = o.material.isMeshStandardMaterial === true;
  group.add(o);
  return o;
}
const box = (g, x, y, z, w, h, d, m) => mesh(g, new T.BoxGeometry(w, h, d), m, x, y, z);
const cyl = (g, x, y, z, r, h, m) => mesh(g, new T.CylinderGeometry(r, r, h, 32), m, x, y, z);
function rod(g, a, b, r, m) {
  const p = a.clone().lerp(b, 0.5);
  const o = cyl(g, p.x, p.y, p.z, r, a.distanceTo(b), m);
  o.quaternion.setFromUnitVectors(up, b.clone().sub(a).normalize());
  return o;
}

function booth(g) {
  const alloy = solid(0x858996, 0.65);
  box(g, 0, 0.91, 2.35, 2.5, 0.09, 0.94, steel);
  box(g, 0, 0.83, 2.35, 2.4, 0.09, 0.85, black);
  for (const side of [-1, 1]) {
    for (const z of [2, 2.7]) cyl(g, side * 1.1, 0.41, z, 0.038, 0.82, alloy);
    box(g, side * 1.1, 0.035, 2.35, 0.14, 0.05, 0.92, black);
    const x = 0.67 * side;
    box(g, x, 1, 2.35, 0.61, 0.09, 0.77, black);
    box(g, x, 1.048, 2.11, 0.36, 0.012, 0.19, lit(0x244664));
    for (let i = 0; i < 26; i++)
      box(
        g,
        x - 0.156 + i * 0.012,
        1.056,
        2.11,
        0.008,
        0.002,
        0.015 + 0.09 * Math.sin(i * 3.76) ** 2,
        lit(i < 12 ? 0x57dfff : 0xff9440),
      );
    for (const [r, y, m] of [
      [0.208, 1.06, alloy],
      [0.195, 1.07, black],
      [0.146, 1.08, steel],
      [0.133, 1.083, black],
      [0.055, 1.09, lit(0x4e8799)],
    ])
      cyl(g, x, y, 2.44, r, 0.016, m);
    for (const j of [-1, 1]) cyl(g, x - 0.243, 1.059, 2.56 + j * 0.055, 0.036, 0.022, lit(j > 0 ? 0x57ffc1 : 0xffa039));
    box(g, x + 0.244, 1.05, 2.45, 0.014, 0.01, 0.31, steel);
    box(g, x + 0.244, 1.066, 2.43, 0.063, 0.024, 0.025, alloy);
  }
  box(g, 0, 1, 2.35, 0.67, 0.1, 0.78, black);
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * 0.1;
    for (let j = 0; j < 5; j++) {
      cyl(g, x, 1.08, 2.04 + j * 0.075, 0.023, 0.06, steel);
      box(g, x, 1.111, 2.03 + j * 0.075, 0.004, 0.003, 0.019, lit(0xcccccc));
    }
    box(g, x, 1.055, 2.51, 0.012, 0.008, 0.19, steel);
    box(g, x, 1.076, 2.5 + 0.055 * Math.sin(i * 4), 0.065, 0.03, 0.031, alloy);
    box(g, x, 1.055, 2.645, 0.039, 0.008, 0.025, lit(i % 2 ? 0x46bbae : 0xfc8145));
  }
  box(g, 0, 1.055, 2.7, 0.25, 0.008, 0.01, steel);
  box(g, 0, 1.07, 2.7, 0.03, 0.034, 0.054, alloy);
}

// Soft beam shell. Optical density increases with path length through the haze.
function cone(g, p, dir) {
  const mat = new T.ShaderMaterial({
    side: T.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
    uniforms: { flux: { value: new T.Color() }, fog: { value: 0.5 } },
    vertexShader: `varying vec3 n,v; varying float d;
      void main(){vec4 q=modelViewMatrix*vec4(position,1.);
        n=normalMatrix*normal; v=-q.xyz; d=position.y+4.;
        gl_Position=projectionMatrix*q;}`,
    fragmentShader: `uniform vec3 flux; uniform float fog;
      varying vec3 n,v; varying float d;
      void main(){float path=smoothstep(0.,.65,abs(dot(normalize(n),normalize(v))));
        gl_FragColor=vec4(sqrt(flux)*path*fog*1.4*exp(-d*.15)/(1.+d*d*.19),1.);}`,
  });
  const o = mesh(
    g,
    new T.CylinderGeometry(3.28, 0.085, 8, 48, 1, true),
    mat,
    ...p.clone().addScaledVector(dir, 4).toArray(),
  );
  o.quaternion.setFromUnitVectors(up, dir);
  o.userData.beam = true;
  return mat.uniforms;
}

function dispose(g) {
  g.traverse((o) => {
    o.geometry?.dispose();
    if (!o.isSprite) o.material?.map?.dispose();
    o.material?.dispose();
    o.shadow?.dispose();
  });
  g.clear();
}

export class Room {
  constructor(parent) {
    this.r = new T.WebGLRenderer({ antialias: true });
    this.r.shadowMap.enabled = true;
    this.r.toneMapping = T.ACESFilmicToneMapping;
    this.r.toneMappingExposure = 1.35;
    this.canvas = this.r.domElement;
    this.canvas.id = 'room';
    parent.append(this.canvas);
    this.scene = new T.Scene();
    this.scene.background = new T.Color(0x080910);
    this.cam = new T.PerspectiveCamera(43, 1, 0.04, 60);
    this.controls = new T.OrbitControls(this.cam, this.canvas);
    this.controls.minDistance = 0.65;
    this.controls.maxDistance = 18;
    this.controls.maxPolarAngle = 1.54;
    this.controls.maxAzimuthAngle = 1.42;
    this.controls.minAzimuthAngle = -1.42;
    this.reset();
    this.room = new T.Group();
    this.rig = new T.Group();
    this.fill = new T.HemisphereLight(0xdde5ff, 0x89839b, 1);
    const key = new T.DirectionalLight(0xffedd7, 1.1);
    key.position.set(3, 6, 4);
    key.castShadow = true;
    Object.assign(key.shadow.camera, { left: -6, right: 6, bottom: -6, top: 6 });
    key.shadow.normalBias = 0.012;
    this.scene.add(this.fill, key, this.room, this.rig);
    booth(this.scene);
    const glow = document.createElement('canvas');
    glow.width = glow.height = 128;
    const ctx = glow.getContext('2d');
    const falloff = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [d, a] of [
      [0, 1],
      [0.12, 0.64],
      [0.3, 0.17],
      [0.62, 0.04],
      [1, 0],
    ])
      falloff.addColorStop(d, 'rgba(255,255,255,' + a + ')');
    ctx.fillStyle = falloff;
    ctx.fillRect(0, 0, 128, 128);
    this.halo = new T.CanvasTexture(glow);
    this.placement();
  }
  set visible(v) {
    this.canvas.hidden = !v;
  }
  get visible() {
    return !this.canvas.hidden;
  }
  reset() {
    this.cam.position.set(2.25, 2.9, 9.6);
    this.controls.target.set(0, 1.52, 1.3);
    this.controls.update();
  }
  placement() {
    const ray = new T.Raycaster(),
      plane = new T.Plane(),
      start = new V();
    let drag;
    const cast = (e) => {
      const r = this.canvas.getBoundingClientRect();
      ray.setFromCamera(
        new T.Vector2((2 * (e.clientX - r.left)) / r.width - 1, 1 - (2 * (e.clientY - r.top)) / r.height),
        this.cam,
      );
    };
    this.canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (S.tab !== 'rig' || e.button !== 0) return;
        cast(e);
        const hit = ray
          .intersectObjects(this.rig.children, true)
          .find((h) => h.object.isMesh && !h.object.userData.beam);
        const f = hit?.object.parent.userData.fixture;
        S.sel = f?.id ?? null;
        emit('select');
        if (!f) return;
        this.controls.enabled = false;
        this.canvas.setPointerCapture(e.pointerId);
        plane.setFromNormalAndCoplanarPoint(new V(0, 0, 1), hit.point);
        start.copy(hit.point);
        drag = { f, orig: { ...f } };
      },
      true,
    );
    this.canvas.onpointermove = (e) => {
      if (!drag) return;
      cast(e);
      const p = ray.ray.intersectPlane(plane, new V());
      if (!p) return;
      const { f, orig: o } = drag;
      const line = ['line', 'string'].includes(f.shape);
      const dx = clamp(
        (p.x - start.x) / this.width,
        -Math.min(o.x, line ? o.x2 : o.x),
        1 - Math.max(o.x, line ? o.x2 : o.x),
      );
      const dy = clamp((start.y - p.y) / 4, -Math.min(o.y, line ? o.y2 : o.y), 1 - Math.max(o.y, line ? o.y2 : o.y));
      f.x = o.x + dx;
      f.y = o.y + dy;
      if (line) {
        f.x2 = o.x2 + dx;
        f.y2 = o.y2 + dy;
      }
      emit('layout-local');
    };
    this.canvas.onlostpointercapture = () => {
      if (drag) send('fixture_update', { fixture: drag.f, quiet: true });
      this.controls.enabled = true;
      drag = null;
    };
  }
  build(lay) {
    dispose(this.rig);
    this.layout = lay;
    this.lamps = [];
    this.screens = [];
    const width = 4 * S.show.settings.stage.aspect;
    if (width !== this.width) {
      this.width = width;
      dispose(this.room);
      box(this.room, 0, -0.05, 3, width + 2, 0.1, 10, solid(0x44434a, 0.35));
      box(this.room, 0, 2, -0.07, width + 2, 5, 0.13, 0x54545a);
      for (const side of [-1, 1]) box(this.room, side * (width / 2 + 0.95), 2, 3, 0.1, 5, 6, steel).castShadow = false;
      for (let j = 0; j < 2; j++)
        rod(this.room, new V(-width / 2, 3.91 - j * 0.16, 0.28), new V(width / 2, 3.91 - j * 0.16, 0.28), 0.025, steel);
      for (let x = -width / 2; x < width / 2 - 0.2; x += 0.4) {
        rod(this.room, new V(x, 3.91, 0.28), new V(x + 0.2, 3.75, 0.28), 0.014, steel);
        rod(this.room, new V(x + 0.2, 3.75, 0.28), new V(x + 0.4, 3.91, 0.28), 0.014, steel);
      }
    }
    let spots = 0,
      points = 0;
    S.show.fixtures.forEach((f, i) => {
      const g = new T.Group();
      this.rig.add(g);
      g.userData.fixture = f;
      const s = f.size || 1,
        z = f.z ?? 0.35;
      const pos = (x, y) => new V((x - 0.5) * width, Math.max(0.1, (1 - y) * 4), z);
      const p = pos(f.x, f.y);
      if (f.shape === 'screen') {
        const w = 0.22 * s * width,
          h = (w * 9) / 16;
        box(g, p.x, p.y, z, w + 0.06, h + 0.06, 0.055, black);
        const face = mesh(g, new T.PlaneGeometry(w, h), lit(0xffffff), p.x, p.y, z + 0.03);
        this.screens.push({ face, id: f.id });
        return;
      }
      const line = f.shape === 'line',
        string = f.shape === 'string';
      const pts = lay.pos[i].map((a) => pos(...a));
      const stride = Math.max(1, Math.ceil(pts.length / 96));
      let last;
      for (let j = 0; j < pts.length; j += stride) {
        const q = pts[j],
          m = lit(0);
        let light, beam;
        if (f.shape === 'flood') {
          const a = (f.angle * Math.PI) / 180,
            b = ((f.tilt ?? 25) * Math.PI) / 180;
          const dir = new V(Math.cos(a) * Math.cos(b), -Math.sin(a) * Math.cos(b), Math.sin(b));
          const back = q.clone().addScaledVector(dir, -0.15 * s);
          const nose = q.clone().addScaledVector(dir, 0.08 * s);
          rod(g, back, nose, 0.113 * s, black);
          rod(g, nose, nose.clone().addScaledVector(dir, 0.026 * s), 0.097 * s, m);
          rod(g, q, new V(q.x, f.y > 0.5 ? 0 : 3.93, z), 0.021 * s, steel);
          for (let k = 0; k < 4; k++)
            rod(
              g,
              back.clone().addScaledVector(dir, k * 0.028 * s),
              back.clone().addScaledVector(dir, (k * 0.028 + 0.011) * s),
              0.12 * s,
              steel,
            );
          if (spots++ < 8) {
            light = new T.SpotLight(0xffffff, 0, 13, 0.38, 0.55, 2);
            light.position.copy(nose).addScaledVector(dir, 0.04 * s);
            light.target.position.copy(q).add(dir);
            light.castShadow = spots <= 4;
            light.shadow.camera.near = 0.08;
            light.shadow.normalBias = 0.015;
            g.add(light, light.target);
          }
          beam = cone(g, nose, dir);
        } else {
          if (last) rod(g, last, q, line ? 0.013 * s : 0.005, black);
          last = q;
          if (line) {
            box(g, q.x, q.y, z + 0.014, 0.032 * s, 0.025 * s, 0.016, m);
          } else {
            const r = (string ? 0.038 : 0.077) * s;
            if (!string) rod(g, q, new V(q.x, 4, z), 0.006, black);
            cyl(g, q.x, q.y + r, z, r * 0.55, r, steel);
            mesh(g, new T.SphereGeometry(r, 16, 12), m, ...q.toArray());
          }
          if (j % Math.max(stride, Math.ceil(pts.length / 2)) === 0 && points++ < 14) {
            light = new T.PointLight(0xffffff, 0, 3, 2);
            light.position.copy(q);
            g.add(light);
          }
        }
        let glow;
        if (!line) {
          glow = new T.Sprite(
            new T.SpriteMaterial({ map: this.halo, blending: T.AdditiveBlending, depthWrite: false }),
          );
          glow.position.copy(q);
          const diameter = s * (beam ? 1.45 : string ? 0.4 : 0.88);
          glow.scale.setScalar(diameter);
          glow.material.sizeAttenuation = true;
          glow.material.depthTest = false;
          g.add(glow);
        }
        this.lamps.push({
          m,
          light,
          beam,
          glow,
          index: (lay.offsets[i] + j) * 3,
          power: s * (beam ? 52 : line ? 1.6 : string ? 0.75 : 2.4),
        });
      }
    });
  }
  draw(w, h, lay, disp, outputs) {
    if (this.layout !== lay) this.build(lay);
    if (w !== this.w || h !== this.h) {
      this.w = w;
      this.h = h;
      this.r.setSize(w, h);
      this.cam.aspect = w / h;
      this.cam.updateProjectionMatrix();
    }
    const st = S.show.settings.stage;
    this.fill.intensity = 0.18 + st.room * 4;
    for (const { m, light, beam, glow, index: k, power } of this.lamps) {
      m.color.setRGB(disp[k] / 255, disp[k + 1] / 255, disp[k + 2] / 255, T.SRGBColorSpace);
      if (glow) glow.material.color.copy(m.color).multiplyScalar(0.65);
      if (light) {
        light.color.copy(m.color);
        light.intensity = power;
      }
      if (beam) {
        beam.flux.value.copy(m.color);
        beam.fog.value = st.haze;
      }
      m.color.multiplyScalar(4).addScalar(0.014);
    }
    for (const screen of this.screens) {
      const o = outputs.find((o) => o.wall.tvs.some((t) => t.f.id === screen.id));
      if (!o) continue;
      const m = screen.face.material;
      if (m.map?.image !== o.canvas) {
        m.map?.dispose();
        m.map = new T.CanvasTexture(o.canvas);
        m.map.colorSpace = T.SRGBColorSpace;
        const [x, y, w, h] = o.wall.tvs.find((t) => t.f.id === screen.id).region;
        m.map.offset.set(x, y);
        m.map.repeat.set(w, h);
        m.needsUpdate = true;
      }
      m.map.needsUpdate = true;
    }
    this.r.render(this.scene, this.cam);
  }
}
