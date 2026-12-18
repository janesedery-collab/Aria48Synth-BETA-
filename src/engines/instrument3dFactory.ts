import * as THREE from 'three';
import { GmInstrumentSpec } from '../utils/gmInstrumentsCatalog';

export interface DrumPieceHandles {
  kick: THREE.Object3D[];
  snare: THREE.Object3D[];
  hihat: THREE.Object3D[];
  'tom-low': THREE.Object3D[];
  'tom-mid': THREE.Object3D[];
  'tom-high': THREE.Object3D[];
  crash: THREE.Object3D[];
  ride: THREE.Object3D[];
  perc: THREE.Object3D[];
}

export interface InstrumentRigHandles {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  spec: GmInstrumentSpec;
  keys: THREE.Object3D[];
  hammers: THREE.Object3D[];
  malletBars: THREE.Object3D[];
  mallets: THREE.Object3D[];
  strings: THREE.Object3D[];
  fretMarker?: THREE.Object3D;
  bowGroup?: THREE.Object3D;
  valves: THREE.Object3D[];
  slideGroup?: THREE.Object3D;
  toneHoles: THREE.Object3D[];
  bellows?: THREE.Object3D;
  rotors: THREE.Object3D[];
  oscillators: THREE.Object3D[];
  accentMeshes: THREE.Mesh[];
  drumPieces: DrumPieceHandles;
  baseFootprintRadius: number;
  baseHeight: number;
  isFloorGrounded: boolean;
  fretAxis: 'x' | 'y';
  toneHoleAnim: 'y' | 'z' | 'scale';
}

// Shared procedural canvas textures (lightweight & reused across builds)
let cachedWoodTex: THREE.CanvasTexture | null = null;
let cachedMetalTex: THREE.CanvasTexture | null = null;
let cachedHeadTex: THREE.CanvasTexture | null = null;

function getWoodTexture(): THREE.CanvasTexture {
  if (cachedWoodTex) return cachedWoodTex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#d4b48c';
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 2) {
      const wave = Math.sin(y * 0.08) * 14 + Math.cos(y * 0.23) * 6;
      const alpha = 0.08 + ((y * 17) % 10) * 0.012;
      ctx.strokeStyle = `rgba(55, 25, 8, ${alpha.toFixed(3)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(85, y + wave * 0.5, 170, y - wave * 0.5, 256, y);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedWoodTex = tex;
  return tex;
}

function getBrushedMetalTexture(): THREE.CanvasTexture {
  if (cachedMetalTex) return cachedMetalTex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 320; i++) {
      const y = (i * 29) % 256;
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.12)';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(256, y);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedMetalTex = tex;
  return tex;
}

function getDrumHeadTexture(): THREE.CanvasTexture {
  if (cachedHeadTex) return cachedHeadTex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 128, 8, 128, 128, 128);
    grad.addColorStop(0, '#fefce8');
    grad.addColorStop(0.75, '#f1e7d0');
    grad.addColorStop(1, '#cbb994');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = 'rgba(120, 90, 50, 0.18)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(128, 128, 108, 0, Math.PI * 2);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  cachedHeadTex = tex;
  return tex;
}

function makeMaterials(spec: GmInstrumentSpec) {
  const isWoodFamily =
    spec.family === 'Guitar' ||
    spec.family === 'Strings' ||
    spec.family === 'Ethnic' ||
    spec.archetype === 'upright-piano' ||
    spec.archetype === 'harpsichord' ||
    spec.archetype === 'clavinet' ||
    spec.archetype === 'drawbar-organ' ||
    spec.archetype === 'church-organ' ||
    spec.archetype === 'reed-organ' ||
    spec.archetype === 'shehnai' ||
    spec.archetype === 'woodblock' ||
    spec.archetype === 'taiko-tom' ||
    spec.archetype === 'upright-bass' ||
    spec.archetype === 'oboe' ||
    spec.archetype === 'english-horn' ||
    spec.archetype === 'clarinet' ||
    spec.archetype === 'piccolo' ||
    spec.archetype === 'bassoon' ||
    spec.archetype === 'recorder' ||
    spec.archetype === 'shakuhachi' ||
    spec.archetype === 'pan-flute';

  const isMetalPrimary =
    spec.family === 'Brass' ||
    spec.archetype === 'saxophone' ||
    spec.archetype === 'soprano-sax' ||
    spec.archetype === 'bari-sax' ||
    spec.archetype === 'flute' ||
    spec.archetype === 'whistle' ||
    spec.archetype === 'vibraphone' ||
    spec.archetype === 'synth-bass-303' ||
    spec.archetype === 'hand-bell' ||
    spec.archetype === 'steel-drum' ||
    spec.archetype === 'tubular-bells' ||
    spec.archetype === 'cymbal' ||
    spec.archetype === 'harmonica';

  const secCol = new THREE.Color(spec.secondaryHex);
  const secSat = Math.max(secCol.r, secCol.g, secCol.b) - Math.min(secCol.r, secCol.g, secCol.b);
  const isMetalSecondary =
    spec.family === 'Brass' ||
    spec.family === 'Reed' ||
    spec.family === 'Pipe' ||
    spec.archetype === 'vibraphone' ||
    spec.archetype === 'tubular-bells' ||
    (secSat < 0.22 && secCol.r > 0.45 && spec.archetype !== 'accordion' && spec.archetype !== 'shamisen-koto' && spec.archetype !== 'taiko-tom' && spec.archetype !== 'timpani' && spec.archetype !== 'acoustic-guitar');

  const primary = new THREE.MeshStandardMaterial({
    color: new THREE.Color(spec.primaryHex),
    map: isWoodFamily ? getWoodTexture() : isMetalPrimary ? getBrushedMetalTexture() : null,
    roughness: isMetalPrimary ? 0.24 : isWoodFamily ? 0.44 : 0.38,
    metalness: isMetalPrimary ? 0.86 : 0.14,
  });

  const secondary = new THREE.MeshStandardMaterial({
    color: secCol,
    map: isMetalSecondary ? getBrushedMetalTexture() : null,
    roughness: isMetalSecondary ? 0.25 : 0.48,
    metalness: isMetalSecondary ? 0.84 : 0.12,
  });

  const darkTrim = new THREE.MeshStandardMaterial({
    color: 0x18181b,
    roughness: 0.68,
    metalness: 0.15,
  });

  const ivory = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.32,
    metalness: 0.04,
  });

  const woodWarm = new THREE.MeshStandardMaterial({
    color: 0x8b4513,
    map: getWoodTexture(),
    roughness: 0.52,
    metalness: 0.06,
  });

  const drumHead = new THREE.MeshStandardMaterial({
    color: 0xfef9c3,
    map: getDrumHeadTexture(),
    roughness: 0.72,
    metalness: 0.02,
  });

  const accentGlow = new THREE.MeshStandardMaterial({
    color: new THREE.Color(spec.accentHex),
    emissive: new THREE.Color(spec.accentHex),
    emissiveIntensity: 0.45,
    roughness: 0.22,
    metalness: 0.35,
  });

  const brassGold = new THREE.MeshStandardMaterial({
    color: 0xeab308,
    map: getBrushedMetalTexture(),
    roughness: 0.2,
    metalness: 0.9,
  });

  return {
    primary,
    secondary,
    darkTrim,
    ivory,
    woodWarm,
    drumHead,
    accentGlow,
    brassGold,
  };
}

function addShadowMesh(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  pos?: [number, number, number],
  rot?: [number, number, number],
  scale?: [number, number, number]
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  if (pos) m.position.set(pos[0], pos[1], pos[2]);
  if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
  if (scale) m.scale.set(scale[0], scale[1], scale[2]);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

function buildKeyboardBank(
  parent: THREE.Object3D,
  keysOut: THREE.Object3D[],
  ivoryMat: THREE.Material,
  ebonyMat: THREE.Material,
  accentMat: THREE.Material,
  width = 1.65,
  baseY = 0.78,
  baseZ = 0.65,
  keyCountWhite = 18
) {
  const bank = new THREE.Group();
  bank.position.set(0, baseY, baseZ);
  parent.add(bank);

  const whiteW = width / keyCountWhite;
  const whiteGeo = new THREE.BoxGeometry(whiteW * 0.88, 0.055, 0.26);
  const blackGeo = new THREE.BoxGeometry(whiteW * 0.56, 0.065, 0.16);
  const ledGeo = new THREE.BoxGeometry(whiteW * 0.72, 0.015, 0.025);

  const pattern = [1, 1, 0, 1, 1, 1, 0]; // black key after C,D, (gap), F,G,A, (gap)
  for (let i = 0; i < keyCountWhite; i++) {
    const x = -width * 0.5 + whiteW * (i + 0.5);
    const pivot = new THREE.Group();
    pivot.position.set(x, 0, -0.11);
    const keyMesh = addShadowMesh(pivot, whiteGeo, ivoryMat, [0, 0, 0.11]);
    keyMesh.userData.baseY = 0;
    const led = new THREE.Mesh(ledGeo, accentMat);
    led.position.set(0, 0.03, 0.02);
    pivot.add(led);
    bank.add(pivot);
    keysOut.push(pivot);

    if (i < keyCountWhite - 1 && pattern[i % 7] === 1) {
      const bPivot = new THREE.Group();
      bPivot.position.set(x + whiteW * 0.5, 0.028, -0.11);
      addShadowMesh(bPivot, blackGeo, ebonyMat, [0, 0, 0.08]);
      bank.add(bPivot);
      keysOut.push(bPivot);
    }
  }
}

function buildGuitarShape(style: 'acoustic' | 'strat' | 'jazz' | 'bass' | 'banjo' | 'lespaul' | 'flyingv'): THREE.Shape {
  const s = new THREE.Shape();
  if (style === 'banjo') {
    s.absarc(0, 0, 0.44, 0, Math.PI * 2, false);
    return s;
  }
  if (style === 'flyingv') {
    s.moveTo(-0.46, -0.58);
    s.lineTo(-0.24, -0.58);
    s.lineTo(0, -0.14);
    s.lineTo(0.24, -0.58);
    s.lineTo(0.46, -0.58);
    s.lineTo(0.14, 0.36);
    s.lineTo(-0.14, 0.36);
    s.closePath();
    return s;
  }
  if (style === 'lespaul') {
    s.moveTo(0, -0.54);
    s.bezierCurveTo(0.44, -0.54, 0.46, -0.14, 0.24, 0.04);
    s.bezierCurveTo(0.32, 0.26, 0.3, 0.46, 0.14, 0.42);
    s.bezierCurveTo(0.1, 0.28, 0.08, 0.34, 0, 0.36);
    s.bezierCurveTo(-0.28, 0.56, -0.4, 0.3, -0.24, 0.04);
    s.bezierCurveTo(-0.46, -0.14, -0.44, -0.54, 0, -0.54);
    return s;
  }
  if (style === 'strat' || style === 'bass') {
    const w = style === 'bass' ? 0.36 : 0.38;
    s.moveTo(0, -0.52);
    s.bezierCurveTo(w * 1.15, -0.52, w * 1.1, -0.1, w * 0.68, 0.04);
    s.bezierCurveTo(w * 0.85, 0.25, w * 0.92, 0.46, w * 0.45, 0.55);
    s.bezierCurveTo(w * 0.24, 0.58, w * 0.22, 0.36, 0.12, 0.34);
    s.lineTo(-0.12, 0.34);
    s.bezierCurveTo(-w * 0.22, 0.38, -w * 0.28, 0.62, -w * 0.48, 0.58);
    s.bezierCurveTo(-w * 0.95, 0.46, -w * 0.82, 0.22, -w * 0.68, 0.04);
    s.bezierCurveTo(-w * 1.1, -0.1, -w * 1.15, -0.52, 0, -0.52);
    return s;
  }
  // Figure-8 acoustic / jazz guitar
  const upperW = style === 'jazz' ? 0.36 : 0.33;
  const lowerW = style === 'jazz' ? 0.46 : 0.43;
  s.moveTo(0, -0.55);
  s.bezierCurveTo(lowerW * 1.15, -0.55, lowerW * 1.12, -0.15, 0.24, 0.04);
  s.bezierCurveTo(upperW * 1.05, 0.22, upperW * 1.02, 0.5, 0, 0.52);
  s.bezierCurveTo(-upperW * 1.02, 0.5, -upperW * 1.05, 0.22, -0.24, 0.04);
  s.bezierCurveTo(-lowerW * 1.12, -0.15, -lowerW * 1.15, -0.55, 0, -0.55);
  return s;
}

function buildDoubleBassShape(scale = 1): THREE.Shape {
  // Sloped-shoulder orchestral double bass silhouette (distinct from rounded violin bouts)
  const s = new THREE.Shape();
  s.moveTo(0, -0.58 * scale);
  s.bezierCurveTo(0.42 * scale, -0.58 * scale, 0.44 * scale, -0.18 * scale, 0.16 * scale, -0.02 * scale);
  s.bezierCurveTo(0.2 * scale, 0.08 * scale, 0.24 * scale, 0.18 * scale, 0.28 * scale, 0.26 * scale);
  s.lineTo(0.09 * scale, 0.54 * scale);
  s.lineTo(-0.09 * scale, 0.54 * scale);
  s.lineTo(-0.28 * scale, 0.26 * scale);
  s.bezierCurveTo(-0.24 * scale, 0.18 * scale, -0.2 * scale, 0.08 * scale, -0.16 * scale, -0.02 * scale);
  s.bezierCurveTo(-0.44 * scale, -0.18 * scale, -0.42 * scale, -0.58 * scale, 0, -0.58 * scale);
  return s;
}

function buildViolinShape(scale = 1): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(0, -0.52 * scale);
  s.bezierCurveTo(0.36 * scale, -0.52 * scale, 0.36 * scale, -0.18 * scale, 0.14 * scale, -0.05 * scale);
  s.bezierCurveTo(0.2 * scale, 0.02 * scale, 0.2 * scale, 0.12 * scale, 0.15 * scale, 0.18 * scale);
  s.bezierCurveTo(0.3 * scale, 0.28 * scale, 0.28 * scale, 0.5 * scale, 0, 0.5 * scale);
  s.bezierCurveTo(-0.28 * scale, 0.5 * scale, -0.3 * scale, 0.28 * scale, -0.15 * scale, 0.18 * scale);
  s.bezierCurveTo(-0.2 * scale, 0.12 * scale, -0.2 * scale, 0.02 * scale, -0.14 * scale, -0.05 * scale);
  s.bezierCurveTo(-0.36 * scale, -0.18 * scale, -0.36 * scale, -0.52 * scale, 0, -0.52 * scale);
  return s;
}

function buildGrandPianoShape(): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(-0.92, -0.55);
  s.lineTo(0.92, -0.55);
  s.lineTo(0.92, 0.05);
  s.bezierCurveTo(0.92, 0.55, 0.45, 0.6, 0.22, 1.05);
  s.bezierCurveTo(0.0, 1.48, -0.65, 1.55, -0.92, 1.12);
  s.closePath();
  return s;
}

export function buildInstrument3DModel(spec: GmInstrumentSpec): InstrumentRigHandles {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const mats = makeMaterials(spec);
  const rig: InstrumentRigHandles = {
    root,
    bodyGroup,
    spec,
    keys: [],
    hammers: [],
    malletBars: [],
    mallets: [],
    strings: [],
    valves: [],
    toneHoles: [],
    rotors: [],
    oscillators: [],
    accentMeshes: [],
    drumPieces: {
      kick: [],
      snare: [],
      hihat: [],
      'tom-low': [],
      'tom-mid': [],
      'tom-high': [],
      crash: [],
      ride: [],
      perc: [],
    },
    baseFootprintRadius: 1.15,
    baseHeight: 1.5,
    isFloorGrounded: true,
    fretAxis: 'y',
    toneHoleAnim: 'z',
  };

  const trackAccent = (m: THREE.Mesh) => {
    rig.accentMeshes.push(m);
    return m;
  };

  const arch = spec.archetype;
  const variant = spec.variantSeed;

  // =========================================================================
  // 1. PIANOS & KEYBOARDS & HARPSICHORDS
  // =========================================================================
  if (arch === 'grand-piano' || arch === 'harpsichord') {
    const isHarpsichord = arch === 'harpsichord';
    const shape = buildGrandPianoShape();
    const caseGeo = new THREE.ExtrudeGeometry(shape, {
      depth: isHarpsichord ? 0.18 : 0.26,
      bevelEnabled: true,
      bevelThickness: 0.025,
      bevelSize: 0.02,
      bevelSegments: 3,
    });
    caseGeo.rotateX(-Math.PI / 2);
    const body = addShadowMesh(bodyGroup, caseGeo, mats.primary, [0, 0.72, 0.1]);
    if (isHarpsichord) body.scale.set(0.84, 1, 1.12);

    // Soundboard + brass harp plate + strings + rising hammers inside rim
    const harpGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.02, bevelEnabled: false });
    harpGeo.rotateX(-Math.PI / 2);
    addShadowMesh(bodyGroup, harpGeo, mats.brassGold, [0, 0.94, 0.1], [0, 0, 0], [0.88, 1, 0.88]);

    for (let s = 0; s < 14; s++) {
      const x = -0.66 + s * 0.098;
      const len = 0.96 - s * 0.038;
      const strMesh = addShadowMesh(
        bodyGroup,
        new THREE.CylinderGeometry(0.005, 0.005, len, 6),
        mats.secondary,
        [x, 0.97, 0.26 - len * 0.45],
        [Math.PI / 2, 0, 0.05]
      );
      rig.strings.push(strMesh);
      const hammer = addShadowMesh(
        bodyGroup,
        new THREE.BoxGeometry(0.042, 0.04, 0.07),
        mats.ivory,
        [x, 0.96, 0.38]
      );
      rig.hammers.push(hammer);
    }

    // Properly hinged lid pivoting along the left straight rim (x = -0.92)
    const lidGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.035,
      bevelEnabled: true,
      bevelThickness: 0.01,
      bevelSize: 0.01,
      bevelSegments: 2,
    });
    lidGeo.rotateX(-Math.PI / 2);
    const lidPivot = new THREE.Group();
    lidPivot.position.set(-0.92, 0.99, 0.1);
    lidPivot.rotation.set(0, 0, 0.46);
    bodyGroup.add(lidPivot);
    const lid = addShadowMesh(lidPivot, lidGeo, mats.primary, [0.92, 0, 0]);
    if (isHarpsichord) lidPivot.scale.set(0.84, 1, 1.12);
    // Brass lid prop stick anchored cleanly from right rim up to underside of open lid
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.016, 0.016, 0.72, 8), mats.brassGold, [0.56, 1.28, 0.06], [0, 0, 0.22]);

    // 3 legs + pedal lyre
    const legGeo = new THREE.CylinderGeometry(0.052, 0.032, 0.72, 10);
    [[-0.78, 0.36, 0.5], [0.78, 0.36, 0.5], [-0.35, 0.36, -0.78]].forEach((p) => {
      addShadowMesh(bodyGroup, legGeo, mats.primary, p as [number, number, number]);
      addShadowMesh(bodyGroup, new THREE.SphereGeometry(0.042, 8, 8), mats.brassGold, [p[0], 0.042, p[2]]);
    });
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.28, 0.58, 0.05), mats.primary, [0, 0.32, 0.48]);
    for (let p = -1; p <= 1; p++) {
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.045, 0.025, 0.12), mats.brassGold, [p * 0.075, 0.06, 0.54]);
    }

    // Keyboard bed + interactive keys (double manual for harpsichord)
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.86, 0.1, 0.36), mats.primary, [0, 0.73, 0.78]);
    buildKeyboardBank(bodyGroup, rig.keys, mats.ivory, mats.darkTrim, mats.accentGlow, 1.66, 0.79, 0.84, 21);
    if (isHarpsichord) {
      buildKeyboardBank(bodyGroup, rig.keys, mats.darkTrim, mats.ivory, mats.accentGlow, 1.56, 0.87, 0.67, 18);
    }
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.62, 0.014, 0.014), mats.accentGlow, [0, 0.83, 0.66]));
    rig.baseFootprintRadius = 1.35;
    rig.baseHeight = 1.75;
  } else if (arch === 'upright-piano' || arch === 'celesta') {
    const isCelesta = arch === 'celesta';
    const w = isCelesta ? 1.25 : 1.72;
    const h = isCelesta ? 1.08 : 1.44;
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(w, h, 0.46), mats.primary, [0, h * 0.5 + 0.04, -0.08]);
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(w + 0.06, 0.08, 0.52), mats.secondary, [0, h + 0.06, -0.06]);
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(w * 0.94, 0.12, 0.42), mats.primary, [0, 0.72, 0.28]);
    // Music desk & pedals
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.68, 0.28, 0.025), mats.woodWarm, [0, h * 0.8, 0.18], [-0.18, 0, 0]);
    for (let p = -1; p <= 1; p++) {
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.05, 0.03, 0.12), mats.brassGold, [p * 0.1, 0.06, 0.18]);
    }
    // Exposed hammers / celesta chimes through front grille
    for (let i = 0; i < 12; i++) {
      const hx = -w * 0.38 + (i / 11) * w * 0.76;
      const hm = addShadowMesh(
        bodyGroup,
        isCelesta ? new THREE.BoxGeometry(0.048, 0.022, 0.12) : new THREE.SphereGeometry(0.028, 8, 8),
        isCelesta ? mats.secondary : mats.ivory,
        [hx, h * 0.78, 0.18]
      );
      rig.hammers.push(hm);
    }
    buildKeyboardBank(bodyGroup, rig.keys, mats.ivory, mats.darkTrim, mats.accentGlow, w * 0.9, 0.79, 0.34, isCelesta ? 14 : 20);
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(w * 0.86, 0.026, 0.024), mats.accentGlow, [0, 0.96, 0.16]));
    rig.baseFootprintRadius = 1.1;
    rig.baseHeight = h + 0.15;
  } else if (arch === 'electric-piano' || arch === 'clavinet') {
    const isClav = arch === 'clavinet';
    const w = 1.62;
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(w, 0.18, 0.62), mats.primary, [0, 0.78, 0]);
    // Curved Rhodes top / flat clavinet lid
    if (isClav) {
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(w - 0.04, 0.08, 0.44), mats.woodWarm, [0, 0.91, -0.06]);
    } else {
      const domeGeo = new THREE.CylinderGeometry(0.24, 0.24, w - 0.04, 16, 1, false, 0, Math.PI);
      domeGeo.rotateZ(Math.PI / 2);
      addShadowMesh(bodyGroup, domeGeo, mats.secondary, [0, 0.87, -0.08], [0, 0, 0], [1, 0.6, 1.3]);
    }
    // 4 chrome/steel stand legs
    const legGeo = new THREE.CylinderGeometry(0.022, 0.018, 0.72, 8);
    [[-0.72, 0.36, 0.22], [0.72, 0.36, 0.22], [-0.72, 0.36, -0.22], [0.72, 0.36, -0.22]].forEach((p) =>
      addShadowMesh(bodyGroup, legGeo, mats.secondary, p as [number, number, number])
    );
    // Front control knobs / switches
    for (let k = 0; k < 5; k++) {
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.022, 0.022, 0.03, 10), mats.brassGold, [-0.58 + k * 0.12, 0.88, 0.26]);
    }
    buildKeyboardBank(bodyGroup, rig.keys, mats.ivory, mats.darkTrim, mats.accentGlow, w * 0.9, 0.84, 0.24, 18);
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(w * 0.88, 0.025, 0.02), mats.accentGlow, [0, 0.9, 0.31]));
    rig.baseFootprintRadius = 1.05;
    rig.baseHeight = 1.15;
  } else if (arch === 'dx-fm-piano') {
    // Sleek 80s DX7-inspired FM electric synth-piano with membrane buttons, cartridge bay & glowing FM oscillator
    const w = 1.66;
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(w, 0.14, 0.58), mats.primary, [0, 0.78, 0]);
    // X-stand crossed legs
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.024, 0.024, 0.98, 8), mats.darkTrim, [0, 0.38, 0], [0, 0, 0.62]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.024, 0.024, 0.98, 8), mats.darkTrim, [0, 0.38, 0], [0, 0, -0.62]);
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.92, 0.04, 0.42), mats.darkTrim, [0, 0.02, 0]);
    // Teal/emerald membrane operator grid + LCD + ROM cartridge slot
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.48, 0.03, 0.22), mats.secondary, [0, 0.86, -0.15]);
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.36, 0.025, 0.1), mats.accentGlow, [-0.46, 0.88, -0.15]));
    for (let b = 0; b < 10; b++) {
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.068, 0.02, 0.07), b % 2 === 0 ? mats.secondary : mats.ivory, [-0.14 + b * 0.088, 0.88, -0.15]);
    }
    const fmRing = trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.18, 0.022, 10, 28), mats.accentGlow, [0, 1.18, -0.18]));
    rig.rotors.push(fmRing);
    rig.oscillators.push(fmRing);
    buildKeyboardBank(bodyGroup, rig.keys, mats.ivory, mats.darkTrim, mats.accentGlow, w * 0.9, 0.84, 0.19, 19);
    rig.baseFootprintRadius = 1.05;
    rig.baseHeight = 1.45;
  }

  // =========================================================================
  // 2. CHROMATIC PERCUSSION & MALLETS
  // =========================================================================
  else if (arch === 'vibraphone') {
    const barCount = 13;
    const width = 1.76;
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(width + 0.12, 0.09, 0.66), mats.primary, [0, 0.82, 0]);
    const legGeo = new THREE.CylinderGeometry(0.024, 0.02, 0.82, 8);
    [[-0.82, 0.41, 0.25], [0.82, 0.41, 0.25], [-0.82, 0.41, -0.25], [0.82, 0.41, -0.25]].forEach((p) =>
      addShadowMesh(bodyGroup, legGeo, mats.secondary, p as [number, number, number])
    );
    // Sustain damper pedal + crossbar
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.28, 0.035, 0.16), mats.brassGold, [0, 0.06, 0.22]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.014, 0.014, 0.76, 8), mats.secondary, [0, 0.44, 0.08]);
    // Brushed alloy bars + motor-driven spinning butterfly discs inside resonator tops
    for (let i = 0; i < barCount; i++) {
      const t = i / (barCount - 1);
      const x = -width * 0.45 + t * width * 0.9;
      const barLen = 0.52 - t * 0.22;
      const bar = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.092, 0.03, barLen), mats.secondary, [x, 0.92, 0]);
      rig.malletBars.push(bar);
      const resLen = 0.5 - t * 0.3;
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.034, 0.03, resLen, 10), mats.brassGold, [x, 0.82 - resLen * 0.5, 0]);
      if (i % 2 === 0) {
        const disc = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.03, 0.03, 0.008, 10), mats.accentGlow, [x, 0.87, 0], [Math.PI / 2, 0, 0]);
        rig.rotors.push(disc);
      }
    }
    [-0.32, 0.32].forEach((mx) => {
      const mallet = new THREE.Group();
      mallet.position.set(mx, 1.15, 0.28);
      addShadowMesh(mallet, new THREE.CylinderGeometry(0.01, 0.01, 0.42, 8), mats.woodWarm, [0, 0, -0.15], [Math.PI / 2, 0, 0]);
      addShadowMesh(mallet, new THREE.SphereGeometry(0.044, 12, 12), mats.ivory, [0, 0, -0.36]);
      bodyGroup.add(mallet);
      rig.mallets.push(mallet);
    });
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(width, 0.024, 0.024), mats.accentGlow, [0, 0.86, 0.34]));
    rig.baseFootprintRadius = 1.15;
    rig.baseHeight = 1.3;
  } else if (arch === 'mallet-bars' || arch === 'dulcimer') {
    const isDulcimer = arch === 'dulcimer';
    const barCount = 14;
    const width = 1.78;
    // Frame + stand
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(width + 0.12, 0.1, 0.68), mats.primary, [0, 0.82, 0]);
    const legGeo = new THREE.CylinderGeometry(0.024, 0.02, 0.82, 8);
    [[-0.82, 0.41, 0.26], [0.82, 0.41, 0.26], [-0.82, 0.41, -0.26], [0.82, 0.41, -0.26]].forEach((p) =>
      addShadowMesh(bodyGroup, legGeo, mats.darkTrim, p as [number, number, number])
    );
    // Graduated tone bars + hanging resonator tubes
    for (let i = 0; i < barCount; i++) {
      const t = i / (barCount - 1);
      const x = -width * 0.46 + t * width * 0.92;
      const barLen = 0.54 - t * 0.24;
      const bar = addShadowMesh(
        bodyGroup,
        new THREE.BoxGeometry(0.088, 0.032, barLen),
        i % 2 === 0 ? mats.secondary : mats.brassGold,
        [x, 0.92, 0]
      );
      rig.malletBars.push(bar);
      if (!isDulcimer) {
        const resLen = 0.52 - t * 0.34;
        addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.032, 0.028, resLen, 10), mats.secondary, [x, 0.82 - resLen * 0.5, 0]);
      }
    }
    // Twin articulated mallets
    [-0.35, 0.35].forEach((mx) => {
      const mallet = new THREE.Group();
      mallet.position.set(mx, 1.15, 0.28);
      addShadowMesh(mallet, new THREE.CylinderGeometry(0.01, 0.01, 0.42, 8), mats.woodWarm, [0, 0, -0.15], [Math.PI / 2, 0, 0]);
      addShadowMesh(mallet, new THREE.SphereGeometry(0.045, 12, 12), mats.accentGlow, [0, 0, -0.36]);
      bodyGroup.add(mallet);
      rig.mallets.push(mallet);
    });
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(width, 0.024, 0.024), mats.accentGlow, [0, 0.86, 0.35]));
    rig.baseFootprintRadius = 1.15;
    rig.baseHeight = 1.3;
  } else if (arch === 'music-box') {
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.15, 0.46, 0.82), mats.primary, [0, 0.27, 0]);
    const lid = addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.15, 0.06, 0.82), mats.woodWarm, [0, 0.72, -0.35], [-0.85, 0, 0]);
    lid.castShadow = true;
    const drum = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.16, 0.16, 0.68, 20), mats.brassGold, [-0.08, 0.55, 0], [0, 0, Math.PI / 2]);
    rig.rotors.push(drum);
    for (let t = 0; t < 12; t++) {
      const tine = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.032, 0.018, 0.26), mats.secondary, [-0.34 + t * 0.056, 0.54, 0.2]);
      rig.malletBars.push(tine);
    }
    trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.14, 0.018, 10, 24), mats.accentGlow, [0.62, 0.28, 0], [0, Math.PI / 2, 0]));
    rig.baseFootprintRadius = 0.9;
    rig.baseHeight = 1.15;
  } else if (arch === 'tubular-bells') {
    // Tall orchestral chime rack
    const frameH = 1.92;
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.36, 0.09, 0.45), mats.darkTrim, [0, 0.05, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.03, 0.03, frameH, 10), mats.darkTrim, [-0.62, frameH * 0.5, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.03, 0.03, frameH, 10), mats.darkTrim, [0.62, frameH * 0.5, 0]);
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.34, 0.08, 0.16), mats.primary, [0, frameH, 0]);
    for (let i = 0; i < 10; i++) {
      const len = 1.56 - i * 0.075;
      const x = -0.48 + i * 0.106;
      const tube = addShadowMesh(
        bodyGroup,
        new THREE.CylinderGeometry(0.032, 0.032, len, 14),
        mats.brassGold,
        [x, frameH - len * 0.5 - 0.04, 0]
      );
      rig.malletBars.push(tube);
    }
    const hammer = new THREE.Group();
    hammer.position.set(0, 1.55, 0.34);
    addShadowMesh(hammer, new THREE.CylinderGeometry(0.016, 0.016, 0.36, 8), mats.woodWarm, [0, 0, -0.1]);
    addShadowMesh(hammer, new THREE.CylinderGeometry(0.045, 0.045, 0.14, 12), mats.ivory, [0, 0.18, -0.1], [Math.PI / 2, 0, 0]);
    bodyGroup.add(hammer);
    rig.mallets.push(hammer);
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.26, 0.028, 0.18), mats.accentGlow, [0, frameH + 0.05, 0]));
    rig.baseFootprintRadius = 0.95;
    rig.baseHeight = 2.05;
  }

  // =========================================================================
  // 3. ORGANS, ACCORDIONS, HARMONICAS
  // =========================================================================
  else if (arch === 'drawbar-organ' || arch === 'church-organ') {
    const isChurch = arch === 'church-organ';
    const consoleH = isChurch ? 1.15 : 0.98;
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.75, consoleH, 0.72), mats.primary, [0, consoleH * 0.5, -0.04]);
    buildKeyboardBank(bodyGroup, rig.keys, mats.ivory, mats.darkTrim, mats.accentGlow, 1.48, 0.8, 0.32, 16);
    buildKeyboardBank(bodyGroup, rig.keys, mats.ivory, mats.darkTrim, mats.accentGlow, 1.48, 0.91, 0.16, 16);
    if (isChurch) {
      // Towering organ facade pipes
      for (let p = 0; p < 15; p++) {
        const centerDist = Math.abs(p - 7);
        const pH = 1.45 - centerDist * 0.1;
        const pipe = addShadowMesh(
          bodyGroup,
          new THREE.CylinderGeometry(0.042, 0.036, pH, 12),
          mats.secondary,
          [-0.72 + p * 0.102, consoleH + pH * 0.5 - 0.06, -0.22]
        );
        rig.toneHoles.push(pipe);
      }
      rig.toneHoleAnim = 'scale';
      trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.56, 0.03, 0.05), mats.accentGlow, [0, consoleH + 0.02, -0.04]));
      rig.baseHeight = 2.4;
    } else {
      // Hammond-style drawbars + spinning Leslie speaker rotor at side
      for (let d = 0; d < 9; d++) {
        addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.04, 0.025, 0.16), d % 2 === 0 ? mats.ivory : mats.brassGold, [-0.52 + d * 0.075, 1.0, 0.08]);
      }
      const rotor = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.24, 0.24, 0.14, 14), mats.brassGold, [0, 1.15, -0.18]);
      addShadowMesh(rotor, new THREE.ConeGeometry(0.14, 0.26, 12), mats.accentGlow, [0.16, 0.05, 0], [0, 0, -Math.PI / 2]);
      rig.rotors.push(rotor);
      trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.58, 0.025, 0.025), mats.accentGlow, [0, 0.99, 0.28]));
      rig.baseHeight = 1.45;
    }
    rig.baseFootprintRadius = 1.15;
  } else if (arch === 'reed-organ') {
    // Victorian Harmonium with carved music desk, stop knobs & twin rocking bellows pump treadles
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.52, 1.04, 0.56), mats.primary, [0, 0.52, -0.05]);
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.16, 0.34, 0.05), mats.woodWarm, [0, 1.2, -0.14], [-0.14, 0, 0]);
    for (let s = 0; s < 6; s++) {
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.026, 0.026, 0.06, 10), mats.ivory, [-0.52 + s * 0.21, 0.96, 0.2], [Math.PI / 2, 0, 0]);
    }
    const treadles = new THREE.Group();
    treadles.position.set(0, 0.12, 0.26);
    addShadowMesh(treadles, new THREE.BoxGeometry(0.24, 0.04, 0.32), mats.woodWarm, [-0.22, 0, 0], [0.22, 0, 0]);
    addShadowMesh(treadles, new THREE.BoxGeometry(0.24, 0.04, 0.32), mats.woodWarm, [0.22, 0, 0], [0.22, 0, 0]);
    bodyGroup.add(treadles);
    rig.bellows = treadles;
    buildKeyboardBank(bodyGroup, rig.keys, mats.ivory, mats.darkTrim, mats.accentGlow, 1.32, 0.82, 0.26, 16);
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.36, 0.02, 0.02), mats.accentGlow, [0, 1.05, 0.22]));
    rig.baseFootprintRadius = 1.05;
    rig.baseHeight = 1.5;
  } else if (arch === 'accordion') {
    // Grounded stage cradle stand under Accordion
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.03, 0.26, 0.38, 12), mats.darkTrim, [0, 0.19, -0.02]);
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.82, 0.04, 0.44), mats.darkTrim, [0, 0.38, 0]);

    const bellows = new THREE.Group();
    bellows.position.set(0, 0.78, 0);
    for (let f = -4; f <= 4; f++) {
      addShadowMesh(bellows, new THREE.BoxGeometry(0.042, 0.66, 0.42), f % 2 === 0 ? mats.darkTrim : mats.ivory, [f * 0.048, 0, 0]);
    }
    bodyGroup.add(bellows);
    rig.bellows = bellows;
    // Left bass box & right treble keyboard box
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.24, 0.74, 0.48), mats.primary, [-0.34, 0.78, 0]);
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.26, 0.78, 0.48), mats.primary, [0.35, 0.78, 0]);
    for (let k = 0; k < 10; k++) {
      const kp = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.06, 0.048, 0.14), k % 2 === 0 ? mats.ivory : mats.secondary, [0.46, 0.52 + k * 0.056, 0.16]);
      rig.keys.push(kp);
    }
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.16, 0.54, 0.03), mats.accentGlow, [0.35, 0.78, 0.25]));
    rig.baseFootprintRadius = 0.85;
    rig.baseHeight = 1.3;
  } else if (arch === 'harmonica') {
    // Tabletop display cradle grounded at y=0
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.22, 0.28, 0.04, 18), mats.darkTrim, [0, 0.02, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.022, 0.026, 0.5, 10), mats.darkTrim, [0, 0.27, -0.05]);
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.86, 0.035, 0.22), mats.darkTrim, [0, 0.52, -0.02]);

    const comb = addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.36, 0.18, 0.36), mats.woodWarm, [0, 0.64, 0]);
    addShadowMesh(comb, new THREE.BoxGeometry(1.4, 0.06, 0.4), mats.secondary, [0, 0.11, 0]);
    addShadowMesh(comb, new THREE.BoxGeometry(1.4, 0.06, 0.4), mats.secondary, [0, -0.11, 0]);
    for (let h = 0; h < 10; h++) {
      const hole = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.075, 0.1, 0.04), mats.brassGold, [-0.54 + h * 0.12, 0.64, 0.19]);
      rig.toneHoles.push(hole);
    }
    rig.bellows = comb;
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.3, 0.02, 0.02), mats.accentGlow, [0, 0.78, 0]));
    rig.baseFootprintRadius = 0.9;
    rig.baseHeight = 0.98;
  }

  // =========================================================================
  // 4. GUITARS & ELECTRIC BASSES & ETHNIC FRETTED
  // =========================================================================
  else if (
    arch === 'acoustic-guitar' ||
    arch === 'jazz-guitar' ||
    arch === 'electric-guitar' ||
    arch === 'les-paul-guitar' ||
    arch === 'v-guitar' ||
    arch === 'electric-bass' ||
    arch === 'sitar' ||
    arch === 'banjo'
  ) {
    const isBass = arch === 'electric-bass';
    const isBanjo = arch === 'banjo';
    const isSitar = arch === 'sitar';
    const isFlyingV = arch === 'v-guitar';
    const isLesPaul = arch === 'les-paul-guitar';
    const style =
      isBanjo
        ? 'banjo'
        : isBass
          ? 'bass'
          : isFlyingV
            ? 'flyingv'
            : isLesPaul
              ? 'lespaul'
              : arch === 'electric-guitar'
                ? 'strat'
                : arch === 'jazz-guitar'
                  ? 'jazz'
                  : 'acoustic';

    const neckLen = isBass ? 1.24 : isSitar ? 1.32 : 1.06;
    const gGroup = new THREE.Group();
    gGroup.position.set(0, 0.72, 0);
    gGroup.rotation.set(-0.18, 0, -0.22); // poised upright-diagonal hero guitar pose
    bodyGroup.add(gGroup);

    const bodyShape = buildGuitarShape(style);
    const bodyDepth = style === 'acoustic' || isSitar ? 0.2 : style === 'jazz' ? 0.15 : isLesPaul ? 0.11 : 0.09;
    const bGeo = new THREE.ExtrudeGeometry(bodyShape, {
      depth: bodyDepth,
      bevelEnabled: true,
      bevelThickness: 0.02,
      bevelSize: 0.018,
      bevelSegments: 3,
    });
    bGeo.center();
    addShadowMesh(gGroup, bGeo, isBanjo ? mats.drumHead : mats.primary, [0, -0.1, 0]);

    if (isBanjo) {
      addShadowMesh(gGroup, new THREE.TorusGeometry(0.45, 0.04, 12, 32), mats.secondary, [0, -0.1, 0]);
    }
    if (isSitar) {
      // Sympathetic upper gourd resonator
      addShadowMesh(gGroup, new THREE.SphereGeometry(0.24, 16, 16), mats.woodWarm, [0, 1.12, -0.16]);
    }
    if (isFlyingV) {
      // Distortion half-stack amp cabinet anchored behind the Flying V
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.74, 0.88, 0.42), mats.darkTrim, [0.46, 0.44, -0.46]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.14, 0.14, 0.03, 18), mats.secondary, [0.46, 0.62, -0.24], [Math.PI / 2, 0, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.14, 0.14, 0.03, 18), mats.secondary, [0.46, 0.26, -0.24], [Math.PI / 2, 0, 0]);
    }

    // Neck + fingerboard + frets
    addShadowMesh(gGroup, new THREE.BoxGeometry(0.115, neckLen, 0.06), mats.woodWarm, [0, 0.35 + neckLen * 0.5, 0.01]);
    addShadowMesh(gGroup, new THREE.BoxGeometry(0.118, neckLen * 0.94, 0.02), mats.darkTrim, [0, 0.35 + neckLen * 0.5, 0.045]);
    for (let f = 0; f < 10; f++) {
      addShadowMesh(gGroup, new THREE.BoxGeometry(0.12, 0.009, 0.024), mats.secondary, [0, 0.42 + f * (neckLen / 11), 0.048]);
    }
    // Headstock + tuners
    addShadowMesh(gGroup, new THREE.BoxGeometry(0.16, 0.26, 0.045), mats.primary, [0.02, 0.46 + neckLen, 0.005], [0.1, 0, -0.06]);
    for (let t = 0; t < 4; t++) {
      addShadowMesh(gGroup, new THREE.CylinderGeometry(0.018, 0.018, 0.04, 8), mats.brassGold, [-0.08, 0.4 + neckLen + t * 0.055, 0], [0, 0, Math.PI / 2]);
    }

    // Bridge + pickups / acoustic soundhole
    addShadowMesh(gGroup, new THREE.BoxGeometry(0.2, 0.048, 0.03), mats.secondary, [0, -0.32, bodyDepth * 0.5 + 0.02]);
    if (style === 'acoustic' || isSitar) {
      addShadowMesh(gGroup, new THREE.CylinderGeometry(0.11, 0.11, 0.014, 24), mats.darkTrim, [0, 0.02, bodyDepth * 0.5 + 0.018], [Math.PI / 2, 0, 0]);
      addShadowMesh(gGroup, new THREE.TorusGeometry(0.122, 0.012, 8, 24), mats.ivory, [0, 0.02, bodyDepth * 0.5 + 0.024]);
    } else if (!isBanjo) {
      const puCount = isLesPaul || isFlyingV ? 2 : (variant % 2) + 2;
      for (let pu = 0; pu < puCount; pu++) {
        addShadowMesh(
          gGroup,
          new THREE.BoxGeometry(0.19, isLesPaul || isFlyingV ? 0.09 : 0.06, 0.034),
          isLesPaul ? mats.brassGold : mats.secondary,
          [0, -0.18 + pu * 0.16, bodyDepth * 0.5 + 0.02]
        );
      }
    }

    // Strings
    const strCount = isBass ? 4 : 6;
    for (let s = 0; s < strCount; s++) {
      const x = -0.038 + (s / (strCount - 1)) * 0.076;
      const strMesh = addShadowMesh(
        gGroup,
        new THREE.CylinderGeometry(0.004, 0.004, neckLen + 0.65, 6),
        mats.secondary,
        [x, 0.08 + neckLen * 0.5, bodyDepth * 0.5 + 0.035]
      );
      rig.strings.push(strMesh);
    }

    // Moving pitch fret collar along neck
    rig.fretMarker = trackAccent(
      addShadowMesh(gGroup, new THREE.TorusGeometry(0.075, 0.012, 10, 20), mats.accentGlow, [0, 0.72, 0.04], [Math.PI / 2, 0, 0])
    );

    // Real A-frame tubular stand with neck yoke grounded at y=0
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.68, 0.04, 0.56), mats.darkTrim, [0, 0.02, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.022, 0.96, 8), mats.darkTrim, [0, 0.48, -0.2], [0.16, 0, 0]);
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.36, 0.032, 0.24), mats.darkTrim, [-0.04, 0.22, 0.08], [-0.18, 0, -0.22]);
    addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.09, 0.016, 8, 16, Math.PI), mats.darkTrim, [-0.14, 0.96, -0.1], [Math.PI / 2, 0, Math.PI]);
    rig.baseFootprintRadius = 0.95;
    rig.baseHeight = 1.95;
  }

  // =========================================================================
  // 5. BOWED STRINGS, UPRIGHT BASS, SHAMISEN, KOTO, HARP, TIMPANI
  // =========================================================================
  else if (
    arch === 'bowed-string' ||
    arch === 'cello' ||
    arch === 'pizzicato-strings' ||
    arch === 'upright-bass' ||
    arch === 'string-ensemble'
  ) {
    const isEnsemble = arch === 'string-ensemble';
    const isBass = arch === 'upright-bass';
    const isCello = arch === 'cello';
    const isPizz = arch === 'pizzicato-strings';
    const count = isEnsemble ? 2 : 1;

    for (let idx = 0; idx < count; idx++) {
      const pieceIsCello = isCello || (isEnsemble && idx === 1);
      const scale = isBass ? 1.38 : pieceIsCello ? 1.18 : 0.88;
      const offsetX = isEnsemble ? (idx === 0 ? -0.48 : 0.44) : 0;
      const vGroup = new THREE.Group();
      const baseY = isBass ? 0.92 : pieceIsCello ? 0.84 : 0.68 * scale;
      vGroup.position.set(offsetX, baseY, 0);
      vGroup.rotation.set(
        isBass ? -0.08 : pieceIsCello ? -0.18 : -0.14,
        isEnsemble ? (idx === 0 ? 0.22 : -0.22) : 0,
        0
      );
      bodyGroup.add(vGroup);

      const vShape = isBass ? buildDoubleBassShape(scale) : buildViolinShape(scale);
      const bodyDepth = isBass ? 0.26 : pieceIsCello ? 0.21 : 0.13 * scale;
      const bGeo = new THREE.ExtrudeGeometry(vShape, {
        depth: bodyDepth,
        bevelEnabled: true,
        bevelThickness: 0.018,
        bevelSize: 0.018,
        bevelSegments: 3,
      });
      bGeo.center();
      addShadowMesh(vGroup, bGeo, mats.primary, [0, 0, 0]);

      // Neck, fingerboard, scroll, tailpiece, bridge & F-holes
      const neckZ = bodyDepth * 0.5 + 0.015;
      addShadowMesh(vGroup, new THREE.BoxGeometry(0.08 * scale, 0.85 * scale, 0.045 * scale), mats.darkTrim, [0, 0.55 * scale, neckZ]);
      addShadowMesh(vGroup, new THREE.TorusGeometry(0.058 * scale, 0.022 * scale, 10, 18), mats.primary, [0, 1.02 * scale, neckZ - 0.02], [0, Math.PI / 2, 0]);
      addShadowMesh(vGroup, new THREE.BoxGeometry(0.12 * scale, 0.04 * scale, 0.04 * scale), mats.ivory, [0, -0.05 * scale, neckZ + 0.02]);
      addShadowMesh(vGroup, new THREE.BoxGeometry(0.06 * scale, 0.24 * scale, 0.02 * scale), mats.darkTrim, [0, -0.32 * scale, neckZ]);
      [-0.12 * scale, 0.12 * scale].forEach((fx) => {
        addShadowMesh(vGroup, new THREE.BoxGeometry(0.018 * scale, 0.22 * scale, 0.012), mats.darkTrim, [fx, -0.05 * scale, neckZ - 0.005], [0, 0, fx > 0 ? -0.14 : 0.14]);
      });
      for (let s = 0; s < 4; s++) {
        const strMesh = addShadowMesh(
          vGroup,
          new THREE.CylinderGeometry(isBass ? 0.006 : 0.004, isBass ? 0.006 : 0.004, 1.25 * scale, 6),
          mats.secondary,
          [(-0.025 + s * 0.016) * scale, 0.35 * scale, neckZ + 0.04]
        );
        rig.strings.push(strMesh);
      }

      if (idx === 0) {
        rig.fretMarker = trackAccent(
          addShadowMesh(vGroup, new THREE.TorusGeometry(0.06 * scale, 0.011, 8, 16), mats.accentGlow, [0, 0.6 * scale, neckZ + 0.01], [Math.PI / 2, 0, 0])
        );
        if (isPizz) {
          // Pizzicato plucked acoustic wave ring over the strings (no bow)
          const pluckRing = trackAccent(
            addShadowMesh(vGroup, new THREE.TorusGeometry(0.11, 0.012, 8, 22), mats.accentGlow, [0, 0.06, neckZ + 0.05])
          );
          rig.oscillators.push(pluckRing);
        } else if (!isBass || spec.program1 === 44) {
          const bow = new THREE.Group();
          bow.position.set(0, 0.08 * scale, neckZ + 0.08);
          addShadowMesh(bow, new THREE.CylinderGeometry(0.008, 0.008, 1.15 * scale, 6), mats.woodWarm, [0, 0, 0], [0, 0, Math.PI / 2]);
          addShadowMesh(bow, new THREE.BoxGeometry(1.08 * scale, 0.012, 0.008), mats.ivory, [0, -0.022 * scale, 0]);
          vGroup.add(bow);
          rig.bowGroup = bow;
        }
      }

      // Grounded endpin spike + circular stage stop/base plate
      const pinLen = isBass || pieceIsCello ? 0.42 : 0.46 * scale;
      addShadowMesh(vGroup, new THREE.CylinderGeometry(0.014, 0.01, pinLen, 8), mats.secondary, [0, -0.52 * scale - pinLen * 0.45, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.14, 0.18, 0.032, 16), mats.darkTrim, [offsetX, 0.016, 0.06]);
    }

    if (isEnsemble) {
      // Conductor's sheet-music stand between Violin & Cello
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.16, 0.96, 10), mats.darkTrim, [0, 0.48, 0.36]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.46, 0.32, 0.024), mats.ivory, [0, 0.98, 0.36], [-0.45, 0, 0]);
    }
    rig.baseFootprintRadius = isEnsemble ? 1.25 : 0.9;
    rig.baseHeight = 2.05;
  } else if (arch === 'shamisen-koto') {
    const isKoto = spec.program1 === 108;
    if (isKoto) {
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.92, 0.16, 0.42), mats.primary, [0, 0.34, 0], [0.12, 0, 0]);
      for (let i = 0; i < 11; i++) {
        const bx = -0.78 + i * 0.155;
        const ji = addShadowMesh(bodyGroup, new THREE.ConeGeometry(0.032, 0.075, 4), mats.ivory, [bx, 0.45, (i % 3 - 1) * 0.06]);
        rig.malletBars.push(ji);
        const strMesh = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.004, 0.004, 1.82, 6), mats.secondary, [0, 0.47, -0.14 + i * 0.028], [0, 0, Math.PI / 2]);
        rig.strings.push(strMesh);
      }
      trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.88, 0.025, 0.025), mats.accentGlow, [0, 0.35, 0.22]));
    } else {
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.42, 0.46, 0.16), mats.ivory, [0, 0.48, 0], [-0.15, 0, -0.2]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.075, 1.38, 0.045), mats.primary, [0.18, 1.15, -0.1], [-0.15, 0, -0.2]);
      for (let s = 0; s < 3; s++) {
        rig.strings.push(addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.004, 0.004, 1.48, 6), mats.secondary, [0.16 + s * 0.02, 1.05, -0.02], [-0.15, 0, -0.2]));
      }
      rig.fretMarker = trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.07, 0.014, 8, 16), mats.accentGlow, [0.18, 1.1, -0.06], [Math.PI / 2, 0, 0]));
    }
    rig.baseFootprintRadius = 1.15;
    rig.baseHeight = 1.8;
  } else if (arch === 'orchestral-harp') {
    // Concert Pedal Harp
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.44, 0.14, 0.62), mats.primary, [0, 0.08, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.06, 0.14, 1.78, 12), mats.primary, [0, 0.94, -0.25], [0.24, 0, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.036, 0.052, 1.88, 12), mats.brassGold, [0, 1.02, 0.42]);
    const neckCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 1.94, 0.42),
      new THREE.Vector3(0, 1.74, 0.08),
      new THREE.Vector3(0, 1.66, -0.42),
    ]);
    addShadowMesh(bodyGroup, new THREE.TubeGeometry(neckCurve, 18, 0.045, 10, false), mats.brassGold);
    for (let s = 0; s < 14; s++) {
      const z = -0.32 + (s / 13) * 0.64;
      const strMesh = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.004, 0.004, 1.48 - s * 0.04, 6), s % 4 === 0 ? mats.accentGlow : mats.secondary, [0, 0.96, z]);
      rig.strings.push(strMesh);
    }
    trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.08, 0.018, 8, 18), mats.accentGlow, [0, 1.98, 0.42], [Math.PI / 2, 0, 0]));
    rig.baseFootprintRadius = 0.9;
    rig.baseHeight = 2.08;
  } else if (arch === 'timpani') {
    const kettle = new THREE.LatheGeometry(
      [
        new THREE.Vector2(0.01, 0.16),
        new THREE.Vector2(0.28, 0.24),
        new THREE.Vector2(0.56, 0.56),
        new THREE.Vector2(0.62, 0.88),
        new THREE.Vector2(0.66, 0.92),
      ],
      28
    );
    addShadowMesh(bodyGroup, kettle, mats.primary);
    const head = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.62, 0.62, 0.04, 28), mats.drumHead, [0, 0.91, 0]);
    rig.malletBars.push(head);
    addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.64, 0.022, 10, 32), mats.secondary, [0, 0.92, 0], [Math.PI / 2, 0, 0]);
    // Base floor ring + 6 full-height steel struts + tuning pedal
    addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.64, 0.022, 8, 28), mats.darkTrim, [0, 0.022, 0], [Math.PI / 2, 0, 0]);
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2;
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.018, 0.92, 8), mats.secondary, [Math.cos(ang) * 0.64, 0.46, Math.sin(ang) * 0.64]);
    }
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.14, 0.04, 0.24), mats.darkTrim, [0, 0.05, 0.64], [0.22, 0, 0]);
    [-0.22, 0.22].forEach((mx) => {
      const mallet = new THREE.Group();
      mallet.position.set(mx, 1.18, 0.34);
      addShadowMesh(mallet, new THREE.CylinderGeometry(0.01, 0.01, 0.46, 8), mats.woodWarm, [0, 0, -0.18], [Math.PI / 2, 0, 0]);
      addShadowMesh(mallet, new THREE.SphereGeometry(0.05, 12, 12), mats.ivory, [0, 0, -0.4]);
      bodyGroup.add(mallet);
      rig.mallets.push(mallet);
    });
    trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.65, 0.008, 8, 32), mats.accentGlow, [0, 0.87, 0], [Math.PI / 2, 0, 0]));
    rig.baseFootprintRadius = 0.95;
    rig.baseHeight = 1.35;
  }

  // =========================================================================
  // 6. BRASS FAMILY
  // =========================================================================
  else if (arch === 'trumpet' || arch === 'trombone' || arch === 'tuba' || arch === 'french-horn' || arch === 'brass-section') {
    const isMuted = spec.program1 === 60;
    if (arch === 'trumpet' || arch === 'brass-section') {
      const count = arch === 'brass-section' ? 2 : 1;
      for (let i = 0; i < count; i++) {
        const g = new THREE.Group();
        g.position.set(count === 2 ? (i === 0 ? -0.32 : 0.32) : 0, 0.92, 0);
        g.rotation.set(0.08, count === 2 ? (i === 0 ? 0.15 : -0.15) : 0.25, 0);
        bodyGroup.add(g);

        const bellProfile = [
          new THREE.Vector2(0.02, 0),
          new THREE.Vector2(0.026, 0.35),
          new THREE.Vector2(0.06, 0.56),
          new THREE.Vector2(0.19, 0.7),
        ];
        const bellGeo = new THREE.LatheGeometry(bellProfile, 22);
        bellGeo.rotateX(Math.PI / 2);
        addShadowMesh(g, bellGeo, mats.primary, [0, 0.08, 0.12]);
        addShadowMesh(g, new THREE.CylinderGeometry(0.022, 0.022, 0.95, 12), mats.primary, [0, 0.08, -0.25], [Math.PI / 2, 0, 0]);
        addShadowMesh(g, new THREE.CylinderGeometry(0.02, 0.02, 0.68, 12), mats.primary, [0, -0.05, -0.1], [Math.PI / 2, 0, 0]);
        addShadowMesh(g, new THREE.ConeGeometry(0.045, 0.1, 12), mats.secondary, [0, 0.08, -0.76], [Math.PI / 2, 0, 0]);

        if (isMuted) {
          addShadowMesh(g, new THREE.ConeGeometry(0.13, 0.26, 16), mats.secondary, [0, 0.08, 0.76], [-Math.PI / 2, 0, 0]);
        }

        if (i === 0) {
          for (let v = 0; v < 3; v++) {
            const valve = new THREE.Group();
            valve.position.set(0, 0.14, -0.16 + v * 0.08);
            addShadowMesh(valve, new THREE.CylinderGeometry(0.022, 0.022, 0.2, 10), mats.secondary, [0, -0.05, 0]);
            addShadowMesh(valve, new THREE.CylinderGeometry(0.026, 0.026, 0.024, 12), mats.ivory, [0, 0.07, 0]);
            g.add(valve);
            rig.valves.push(valve);
          }
          trackAccent(addShadowMesh(g, new THREE.TorusGeometry(0.185, 0.008, 8, 24), mats.accentGlow, [0, 0.08, 0.815]));
        }
      }
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.025, 0.2, 0.84, 12), mats.darkTrim, [0, 0.42, 0]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(count === 2 ? 0.72 : 0.16, 0.04, 0.14), mats.darkTrim, [0, 0.84, 0]);
    } else if (arch === 'trombone') {
      const tb = new THREE.Group();
      tb.position.set(0, 0.95, 0);
      tb.rotation.set(0.12, 0.3, 0);
      bodyGroup.add(tb);

      const bellGeo = new THREE.LatheGeometry(
        [new THREE.Vector2(0.025, 0), new THREE.Vector2(0.04, 0.38), new THREE.Vector2(0.12, 0.56), new THREE.Vector2(0.28, 0.72)],
        24
      );
      bellGeo.rotateX(Math.PI / 2);
      addShadowMesh(tb, bellGeo, mats.primary, [0, 0.14, 0.02]);
      addShadowMesh(tb, new THREE.CylinderGeometry(0.025, 0.025, 0.9, 12), mats.primary, [0, 0.14, -0.35], [Math.PI / 2, 0, 0]);

      const slide = new THREE.Group();
      addShadowMesh(slide, new THREE.CylinderGeometry(0.02, 0.02, 1.15, 10), mats.secondary, [0, 0.04, 0.42], [Math.PI / 2, 0, 0]);
      addShadowMesh(slide, new THREE.CylinderGeometry(0.02, 0.02, 1.15, 10), mats.secondary, [0, -0.1, 0.42], [Math.PI / 2, 0, 0]);
      addShadowMesh(slide, new THREE.TorusGeometry(0.07, 0.02, 10, 18, Math.PI), mats.primary, [0, -0.03, 0.99], [0, Math.PI / 2, -Math.PI / 2]);
      tb.add(slide);
      rig.slideGroup = slide;
      trackAccent(addShadowMesh(tb, new THREE.TorusGeometry(0.275, 0.008, 8, 24), mats.accentGlow, [0, 0.14, 0.735]));
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.025, 0.2, 0.86, 12), mats.darkTrim, [0, 0.43, 0]);
    } else if (arch === 'french-horn') {
      const fh = new THREE.Group();
      fh.position.set(0, 0.94, 0);
      bodyGroup.add(fh);
      addShadowMesh(fh, new THREE.TorusGeometry(0.36, 0.026, 14, 36), mats.primary);
      addShadowMesh(fh, new THREE.TorusGeometry(0.26, 0.022, 12, 32), mats.primary, [0, 0, 0.015]);
      // Leadpipe & mouthpiece
      addShadowMesh(fh, new THREE.CylinderGeometry(0.014, 0.02, 0.42, 10), mats.primary, [-0.36, 0.22, 0], [0, 0, 0.55]);
      const bellGeo = new THREE.LatheGeometry(
        [new THREE.Vector2(0.025, 0), new THREE.Vector2(0.08, 0.22), new THREE.Vector2(0.28, 0.42)],
        24
      );
      bellGeo.rotateZ(-0.7);
      addShadowMesh(fh, bellGeo, mats.primary, [0.22, -0.22, 0.02]);
      for (let r = 0; r < 3; r++) {
        const rotor = addShadowMesh(fh, new THREE.CylinderGeometry(0.034, 0.034, 0.05, 12), mats.secondary, [-0.12 + r * 0.09, 0.02, 0.05], [Math.PI / 2, 0, 0]);
        rig.valves.push(rotor);
      }
      trackAccent(addShadowMesh(fh, new THREE.TorusGeometry(0.38, 0.008, 8, 32), mats.accentGlow));
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.025, 0.22, 0.58, 12), mats.darkTrim, [0, 0.29, 0]);
    } else {
      // Tuba mounted on upright floor stand
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.32, 0.36, 0.04, 24), mats.darkTrim, [0, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.03, 0.04, 0.34, 10), mats.darkTrim, [-0.1, 0.19, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.03, 0.04, 0.34, 10), mats.darkTrim, [0.16, 0.19, 0]);

      const tuba = new THREE.Group();
      tuba.position.set(0, 0.72, 0);
      bodyGroup.add(tuba);
      addShadowMesh(tuba, new THREE.TorusGeometry(0.38, 0.055, 14, 32), mats.primary, [0, 0, 0]);
      addShadowMesh(tuba, new THREE.TorusGeometry(0.24, 0.036, 12, 26), mats.primary, [-0.04, -0.02, 0.02]);
      const bellGeo = new THREE.LatheGeometry(
        [new THREE.Vector2(0.06, 0), new THREE.Vector2(0.14, 0.36), new THREE.Vector2(0.38, 0.58)],
        24
      );
      addShadowMesh(tuba, bellGeo, mats.primary, [0.18, 0.34, 0]);
      for (let v = 0; v < 4; v++) {
        const valve = addShadowMesh(tuba, new THREE.CylinderGeometry(0.024, 0.024, 0.18, 10), mats.secondary, [-0.12 + v * 0.075, 0.02, 0.12]);
        rig.valves.push(valve);
      }
      trackAccent(addShadowMesh(tuba, new THREE.TorusGeometry(0.38, 0.01, 8, 24), mats.accentGlow, [0.18, 0.92, 0], [Math.PI / 2, 0, 0]));
    }
    rig.baseFootprintRadius = 1.05;
    rig.baseHeight = 1.8;
  }

  // =========================================================================
  // 7. REED & PIPE WOODWIND INSTRUMENTS (DEDICATED MODELS)
  // =========================================================================
  else if (
    arch === 'saxophone' ||
    arch === 'soprano-sax' ||
    arch === 'bari-sax' ||
    arch === 'oboe' ||
    arch === 'english-horn' ||
    arch === 'clarinet' ||
    arch === 'woodwind-reed' ||
    arch === 'shehnai' ||
    arch === 'bassoon' ||
    arch === 'flute' ||
    arch === 'piccolo' ||
    arch === 'recorder' ||
    arch === 'shakuhachi' ||
    arch === 'pan-flute' ||
    arch === 'blown-bottle' ||
    arch === 'whistle' ||
    arch === 'ocarina-whistle'
  ) {
    if (arch === 'soprano-sax') {
      // Straight Brass Soprano Saxophone with angled neck, ebonite mouthpiece & brass bell on peg stand
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.22, 0.28, 0.04, 18), mats.darkTrim, [0, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.022, 0.028, 0.44, 10), mats.darkTrim, [0, 0.24, 0]);
      const ss = new THREE.Group();
      ss.position.set(0, 0.88, 0);
      ss.rotation.set(0, 0, -0.14);
      bodyGroup.add(ss);
      addShadowMesh(ss, new THREE.CylinderGeometry(0.024, 0.056, 1.18, 16), mats.primary);
      // Curved top neck + ebonite mouthpiece
      const neckCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.58, 0),
        new THREE.Vector3(0.02, 0.7, 0.04),
        new THREE.Vector3(0.06, 0.76, 0.14),
      ]);
      addShadowMesh(ss, new THREE.TubeGeometry(neckCurve, 12, 0.018, 10, false), mats.primary);
      addShadowMesh(ss, new THREE.ConeGeometry(0.02, 0.1, 10), mats.darkTrim, [0.08, 0.78, 0.18], [1.2, 0, -0.2]);
      const bellGeo = new THREE.LatheGeometry([new THREE.Vector2(0.054, 0), new THREE.Vector2(0.08, 0.12), new THREE.Vector2(0.145, 0.2)], 20);
      bellGeo.rotateX(Math.PI);
      addShadowMesh(ss, bellGeo, mats.primary, [0, -0.58, 0]);
      for (let k = 0; k < 8; k++) {
        const cup = addShadowMesh(ss, new THREE.CylinderGeometry(0.022, 0.022, 0.012, 12), mats.ivory, [0, 0.36 - k * 0.095, 0.046], [Math.PI / 2, 0, 0]);
        rig.toneHoles.push(cup);
      }
      trackAccent(addShadowMesh(ss, new THREE.TorusGeometry(0.145, 0.009, 8, 22), mats.accentGlow, [0, -0.78, 0], [Math.PI / 2, 0, 0]));
    } else if (arch === 'saxophone') {
      // Alto / Tenor Saxophone on stage peg stand with curved S-neck & pearl keywork
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.24, 0.3, 0.04, 18), mats.darkTrim, [0, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.024, 0.032, 0.48, 10), mats.darkTrim, [0.06, 0.25, 0]);
      const sax = new THREE.Group();
      sax.position.set(-0.04, 0.9, 0);
      bodyGroup.add(sax);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.09, 0.68, 0.18),
        new THREE.Vector3(0.02, 0.62, 0.05),
        new THREE.Vector3(0, 0.52, 0),
        new THREE.Vector3(0, -0.35, 0),
        new THREE.Vector3(0.12, -0.5, 0.04),
        new THREE.Vector3(0.24, -0.22, 0.08),
      ]);
      addShadowMesh(sax, new THREE.TubeGeometry(curve, 32, 0.045, 14, false), mats.primary);
      addShadowMesh(sax, new THREE.ConeGeometry(0.024, 0.11, 10), mats.darkTrim, [0.11, 0.7, 0.23], [1.25, 0, -0.2]);
      const bellGeo = new THREE.LatheGeometry([new THREE.Vector2(0.045, 0), new THREE.Vector2(0.11, 0.18), new THREE.Vector2(0.21, 0.28)], 22);
      addShadowMesh(sax, bellGeo, mats.primary, [0.24, -0.22, 0.08]);
      for (let k = 0; k < 8; k++) {
        const cup = addShadowMesh(sax, new THREE.CylinderGeometry(0.028, 0.028, 0.014, 12), mats.ivory, [0, 0.38 - k * 0.085, 0.055], [Math.PI / 2, 0, 0]);
        rig.toneHoles.push(cup);
      }
      trackAccent(addShadowMesh(sax, new THREE.TorusGeometry(0.21, 0.009, 8, 24), mats.accentGlow, [0.24, 0.06, 0.08], [Math.PI / 2, 0, 0]));
    } else if (arch === 'bari-sax') {
      // Baritone Saxophone with signature upper pigtail loop, deep U-bow & floor peg
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.26, 0.32, 0.04, 18), mats.darkTrim, [0, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.022, 0.022, 0.32, 10), mats.secondary, [0.02, 0.18, 0.02]);
      const bs = new THREE.Group();
      bs.position.set(-0.06, 0.92, 0);
      bodyGroup.add(bs);
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.12, 0.72, 0.22),
        new THREE.Vector3(0.08, 0.78, 0.04),
        new THREE.Vector3(-0.08, 0.7, 0),
        new THREE.Vector3(0.04, 0.56, 0),
        new THREE.Vector3(0, -0.48, 0),
        new THREE.Vector3(0.14, -0.62, 0.04),
        new THREE.Vector3(0.28, -0.26, 0.06),
        new THREE.Vector3(0.3, 0.22, 0.06),
      ]);
      addShadowMesh(bs, new THREE.TubeGeometry(curve, 40, 0.052, 14, false), mats.primary);
      addShadowMesh(bs, new THREE.ConeGeometry(0.026, 0.12, 10), mats.darkTrim, [0.14, 0.7, 0.27], [1.3, 0, -0.2]);
      const bellGeo = new THREE.LatheGeometry([new THREE.Vector2(0.055, 0), new THREE.Vector2(0.14, 0.2), new THREE.Vector2(0.25, 0.32)], 22);
      addShadowMesh(bs, bellGeo, mats.primary, [0.3, 0.22, 0.06]);
      for (let k = 0; k < 9; k++) {
        const cup = addShadowMesh(bs, new THREE.CylinderGeometry(0.03, 0.03, 0.014, 12), mats.ivory, [0, 0.42 - k * 0.09, 0.062], [Math.PI / 2, 0, 0]);
        rig.toneHoles.push(cup);
      }
      trackAccent(addShadowMesh(bs, new THREE.TorusGeometry(0.25, 0.009, 8, 24), mats.accentGlow, [0.3, 0.54, 0.06], [Math.PI / 2, 0, 0]));
    } else if (arch === 'oboe' || arch === 'english-horn') {
      // Oboe (narrow bell + double-reed staple) & English Horn (pear-shaped Liebesfuss bulb bell + curved silver bocal)
      const isEng = arch === 'english-horn';
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.2, 0.25, 0.038, 18), mats.darkTrim, [0, 0.019, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.016, 0.022, 0.42, 10), mats.darkTrim, [0, 0.22, 0]);
      const ww = new THREE.Group();
      ww.position.set(0, 0.94, 0);
      ww.rotation.set(0, 0, -0.1);
      bodyGroup.add(ww);
      const bodyLen = isEng ? 1.24 : 1.1;
      addShadowMesh(ww, new THREE.CylinderGeometry(0.022, 0.042, bodyLen, 16), mats.primary);
      // Joint ferrules
      addShadowMesh(ww, new THREE.CylinderGeometry(0.03, 0.03, 0.032, 14), mats.secondary, [0, 0.22, 0]);
      addShadowMesh(ww, new THREE.CylinderGeometry(0.04, 0.04, 0.032, 14), mats.secondary, [0, -bodyLen * 0.34, 0]);
      if (isEng) {
        // Bulbous pear bell + curved silver bocal
        addShadowMesh(ww, new THREE.SphereGeometry(0.072, 16, 14), mats.primary, [0, -bodyLen * 0.54, 0], [0, 0, 0], [1, 1.35, 1]);
        const bocal = new THREE.CatmullRomCurve3([
          new THREE.Vector3(0, bodyLen * 0.5, 0),
          new THREE.Vector3(0.02, bodyLen * 0.6, 0.04),
          new THREE.Vector3(0.05, bodyLen * 0.64, 0.14),
        ]);
        addShadowMesh(ww, new THREE.TubeGeometry(bocal, 10, 0.009, 8, false), mats.secondary);
        addShadowMesh(ww, new THREE.ConeGeometry(0.014, 0.055, 8), mats.brassGold, [0.06, bodyLen * 0.64, 0.17], [Math.PI / 2, 0, 0]);
      } else {
        // Straight double-reed staple + flared narrow bell
        addShadowMesh(ww, new THREE.CylinderGeometry(0.009, 0.015, 0.1, 8), mats.brassGold, [0, bodyLen * 0.54, 0]);
        addShadowMesh(ww, new THREE.BoxGeometry(0.018, 0.045, 0.006), mats.ivory, [0, bodyLen * 0.61, 0]);
        addShadowMesh(ww, new THREE.ConeGeometry(0.068, 0.12, 16), mats.primary, [0, -bodyLen * 0.52, 0]);
      }
      for (let k = 0; k < 8; k++) {
        const cup = addShadowMesh(ww, new THREE.CylinderGeometry(0.02, 0.02, 0.012, 12), mats.secondary, [0, 0.36 - k * 0.095, 0.038], [Math.PI / 2, 0, 0]);
        rig.toneHoles.push(cup);
      }
      trackAccent(addShadowMesh(ww, new THREE.TorusGeometry(isEng ? 0.068 : 0.055, 0.008, 8, 18), mats.accentGlow, [0, -bodyLen * 0.52, 0], [Math.PI / 2, 0, 0]));
    } else if (arch === 'bassoon') {
      // Twin-bore Mahogany Bassoon: wing joint + long joint + U-boot + white ivory bell ring + curved silver S-bocal
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.24, 0.3, 0.04, 18), mats.darkTrim, [0, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.022, 0.026, 0.36, 10), mats.darkTrim, [0, 0.18, 0]);
      const bsn = new THREE.Group();
      bsn.position.set(0, 0.92, 0);
      bsn.rotation.set(0, 0, -0.14);
      bodyGroup.add(bsn);
      // Long joint & bell joint (left/rear bore) + wing joint (right/front bore)
      addShadowMesh(bsn, new THREE.CylinderGeometry(0.038, 0.046, 1.38, 16), mats.primary, [-0.036, 0.1, 0]);
      addShadowMesh(bsn, new THREE.CylinderGeometry(0.032, 0.044, 0.92, 16), mats.primary, [0.038, -0.12, 0.01]);
      // Boot cap connecting both bores at bottom + silver bands
      addShadowMesh(bsn, new THREE.CylinderGeometry(0.088, 0.082, 0.24, 16), mats.secondary, [0, -0.58, 0.005], [0, 0, 0], [1.15, 1, 0.72]);
      // Iconic ivory bell crown ring at top
      addShadowMesh(bsn, new THREE.TorusGeometry(0.046, 0.014, 10, 18), mats.ivory, [-0.036, 0.8, 0], [Math.PI / 2, 0, 0]);
      // Long curved silver S-bocal emerging from wing joint
      const bocalCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.038, 0.34, 0.01),
        new THREE.Vector3(0.08, 0.46, 0.08),
        new THREE.Vector3(0.14, 0.54, 0.2),
        new THREE.Vector3(0.12, 0.48, 0.3),
      ]);
      addShadowMesh(bsn, new THREE.TubeGeometry(bocalCurve, 16, 0.01, 8, false), mats.secondary);
      addShadowMesh(bsn, new THREE.ConeGeometry(0.016, 0.055, 8), mats.brassGold, [0.12, 0.46, 0.33], [1.8, 0, 0]);
      for (let k = 0; k < 8; k++) {
        const cup = addShadowMesh(bsn, new THREE.CylinderGeometry(0.022, 0.022, 0.014, 12), mats.secondary, [0.038, 0.24 - k * 0.095, 0.05], [Math.PI / 2, 0, 0]);
        rig.toneHoles.push(cup);
      }
      trackAccent(addShadowMesh(bsn, new THREE.TorusGeometry(0.055, 0.008, 8, 18), mats.accentGlow, [-0.036, 0.76, 0], [Math.PI / 2, 0, 0]));
    } else if (arch === 'clarinet') {
      // Bb Clarinet: angled mouthpiece, barrel, silver-ringed blackwood joints, flared bell on stand
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.22, 0.28, 0.04, 18), mats.darkTrim, [0, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.024, 0.42, 10), mats.darkTrim, [0, 0.22, 0]);
      const cl = new THREE.Group();
      cl.position.set(0, 0.92, 0);
      cl.rotation.set(0, 0, -0.12);
      bodyGroup.add(cl);
      addShadowMesh(cl, new THREE.CylinderGeometry(0.034, 0.038, 1.04, 16), mats.primary);
      addShadowMesh(cl, new THREE.CylinderGeometry(0.044, 0.04, 0.14, 14), mats.primary, [0, 0.56, 0]); // barrel
      addShadowMesh(cl, new THREE.ConeGeometry(0.032, 0.16, 12), mats.darkTrim, [0, 0.69, 0.02], [0.22, 0, 0]); // mouthpiece
      addShadowMesh(cl, new THREE.CylinderGeometry(0.038, 0.098, 0.2, 20), mats.primary, [0, -0.58, 0]); // flared bell
      addShadowMesh(cl, new THREE.TorusGeometry(0.096, 0.009, 8, 20), mats.secondary, [0, -0.68, 0], [Math.PI / 2, 0, 0]);
      for (let k = 0; k < 8; k++) {
        const cup = addShadowMesh(cl, new THREE.CylinderGeometry(0.024, 0.024, 0.014, 12), mats.secondary, [0, 0.4 - k * 0.1, 0.044], [Math.PI / 2, 0, 0]);
        rig.toneHoles.push(cup);
      }
      trackAccent(addShadowMesh(cl, new THREE.TorusGeometry(0.046, 0.008, 8, 18), mats.accentGlow, [0, 0.48, 0], [Math.PI / 2, 0, 0]));
    } else if (arch === 'flute' || arch === 'piccolo') {
      // Horizontal Concert Flute (silver) or Compact Piccolo (blackwood + silver headjoint) on twin-cradle stand
      const isPicc = arch === 'piccolo';
      const len = isPicc ? 0.98 : 1.56;
      const rad = isPicc ? 0.024 : 0.032;
      rig.toneHoleAnim = 'y';
      const flute = new THREE.Group();
      flute.position.set(0, 0.88, 0);
      flute.rotation.set(0, 0, 0.06);
      bodyGroup.add(flute);
      addShadowMesh(flute, new THREE.CylinderGeometry(rad, rad * 0.92, len, 16), mats.primary, [0, 0, 0], [0, 0, Math.PI / 2]);
      // Silver headjoint + embouchure lip plate
      addShadowMesh(flute, new THREE.CylinderGeometry(rad * 1.04, rad * 1.04, len * 0.28, 14), mats.secondary, [-len * 0.36, 0, 0], [0, 0, Math.PI / 2]);
      addShadowMesh(flute, new THREE.BoxGeometry(0.075, 0.018, 0.055), mats.secondary, [-len * 0.38, rad + 0.01, 0]);
      const keyCount = isPicc ? 7 : 9;
      for (let k = 0; k < keyCount; k++) {
        const kx = -len * 0.16 + k * (len * 0.56 / keyCount);
        const keyCap = addShadowMesh(flute, new THREE.CylinderGeometry(0.02, 0.02, 0.014, 12), mats.secondary, [kx, rad + 0.008, 0]);
        rig.toneHoles.push(keyCap);
      }
      trackAccent(addShadowMesh(flute, new THREE.TorusGeometry(rad * 1.15, 0.008, 8, 16), mats.accentGlow, [-len * 0.24, 0, 0], [0, Math.PI / 2, 0]));
      // Twin-post cradle stand grounded at y=0
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.2, 0.26, 0.04, 16), mats.darkTrim, [0, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.016, 0.024, 0.85, 10), mats.darkTrim, [0, 0.44, 0]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.56, 0.028, 0.06), mats.darkTrim, [0, 0.84, 0], [0, 0, 0.06]);
    } else if (arch === 'recorder') {
      // Baroque Wooden Recorder on vertical peg stand: beveled beak mouthpiece, windway window, turned ivory rings
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.2, 0.25, 0.04, 18), mats.darkTrim, [0, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.022, 0.42, 10), mats.darkTrim, [0, 0.22, 0]);
      const rec = new THREE.Group();
      rec.position.set(0, 0.94, 0);
      rec.rotation.set(0, 0, -0.08);
      bodyGroup.add(rec);
      addShadowMesh(rec, new THREE.CylinderGeometry(0.042, 0.032, 1.06, 16), mats.primary);
      // Beveled beak fipple mouthpiece + ivory joint collars
      addShadowMesh(rec, new THREE.ConeGeometry(0.042, 0.18, 14), mats.primary, [0, 0.62, 0]);
      addShadowMesh(rec, new THREE.BoxGeometry(0.028, 0.045, 0.02), mats.darkTrim, [0, 0.44, 0.038]);
      [0.34, -0.18, -0.52].forEach((ry) => {
        addShadowMesh(rec, new THREE.TorusGeometry(0.042, 0.01, 8, 18), mats.ivory, [0, ry, 0], [Math.PI / 2, 0, 0]);
      });
      for (let h = 0; h < 7; h++) {
        const hole = addShadowMesh(rec, new THREE.CylinderGeometry(0.015, 0.015, 0.012, 10), mats.darkTrim, [0, 0.24 - h * 0.095, 0.038], [Math.PI / 2, 0, 0]);
        rig.toneHoles.push(hole);
      }
      trackAccent(addShadowMesh(rec, new THREE.TorusGeometry(0.046, 0.008, 8, 18), mats.accentGlow, [0, 0.34, 0], [Math.PI / 2, 0, 0]));
    } else if (arch === 'shakuhachi') {
      // Japanese Bamboo Shakuhachi with flared root base, node bands & notched utaguchi mouthpiece
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.46, 0.05, 0.34), mats.darkTrim, [0, 0.025, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.022, 0.38, 10), mats.darkTrim, [0, 0.21, 0]);
      const sh = new THREE.Group();
      sh.position.set(0, 0.94, 0);
      sh.rotation.set(0, 0, -0.1);
      bodyGroup.add(sh);
      addShadowMesh(sh, new THREE.CylinderGeometry(0.044, 0.056, 1.12, 16), mats.primary);
      addShadowMesh(sh, new THREE.CylinderGeometry(0.058, 0.078, 0.18, 16), mats.primary, [0, -0.58, 0]); // root flare
      // Bamboo node rings
      [-0.35, -0.02, 0.32].forEach((ny) => {
        addShadowMesh(sh, new THREE.TorusGeometry(0.052, 0.012, 8, 18), mats.secondary, [0, ny, 0], [Math.PI / 2, 0, 0]);
      });
      // Utaguchi notched rim
      addShadowMesh(sh, new THREE.BoxGeometry(0.036, 0.036, 0.024), mats.ivory, [0, 0.55, 0.036]);
      for (let h = 0; h < 5; h++) {
        const hole = addShadowMesh(sh, new THREE.CylinderGeometry(0.018, 0.018, 0.014, 10), mats.darkTrim, [0, 0.2 - h * 0.12, 0.048], [Math.PI / 2, 0, 0]);
        rig.toneHoles.push(hole);
      }
      trackAccent(addShadowMesh(sh, new THREE.TorusGeometry(0.05, 0.008, 8, 18), mats.accentGlow, [0, 0.55, 0], [Math.PI / 2, 0, 0]));
    } else if (arch === 'whistle') {
      // Classic metallic coach / tin pea whistle on stand
      const wGroup = new THREE.Group();
      wGroup.position.set(0, 0.78, 0);
      bodyGroup.add(wGroup);
      rig.toneHoleAnim = 'scale';
      addShadowMesh(wGroup, new THREE.CylinderGeometry(0.2, 0.2, 0.24, 20), mats.primary, [0, 0, 0], [Math.PI / 2, 0, 0]);
      addShadowMesh(wGroup, new THREE.BoxGeometry(0.36, 0.11, 0.22), mats.primary, [0.22, 0.11, 0]);
      const pea = trackAccent(addShadowMesh(wGroup, new THREE.SphereGeometry(0.075, 14, 14), mats.accentGlow, [0, 0, 0]));
      rig.oscillators.push(pea);
      rig.toneHoles.push(pea);
      addShadowMesh(wGroup, new THREE.TorusGeometry(0.1, 0.016, 8, 20), mats.secondary, [-0.26, 0, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.02, 0.16, 0.58, 10), mats.darkTrim, [0, 0.29, 0]);
    } else if (arch === 'pan-flute') {
      // Grounded tabletop wooden stand for Pan Flute
      rig.toneHoleAnim = 'scale';
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.16, 0.05, 0.38), mats.darkTrim, [0, 0.025, 0]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.06, 0.42, 0.06), mats.darkTrim, [-0.36, 0.24, 0]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.06, 0.42, 0.06), mats.darkTrim, [0.36, 0.24, 0]);
      const rack = new THREE.Group();
      rack.position.set(0, 0.78, 0);
      bodyGroup.add(rack);
      for (let p = 0; p < 12; p++) {
        const h = 1.02 - p * 0.056;
        const tube = addShadowMesh(rack, new THREE.CylinderGeometry(0.035, 0.03, h, 12), mats.primary, [-0.48 + p * 0.086, h * 0.5 - 0.38, 0]);
        rig.toneHoles.push(tube);
      }
      addShadowMesh(rack, new THREE.BoxGeometry(1.12, 0.085, 0.1), mats.woodWarm, [0, 0.02, 0]);
      trackAccent(addShadowMesh(rack, new THREE.BoxGeometry(1.08, 0.02, 0.11), mats.accentGlow, [0, 0.09, 0]));
    } else if (arch === 'blown-bottle') {
      // Glossy glass bottle seated on wooden coaster at y=0
      rig.toneHoleAnim = 'scale';
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.36, 0.38, 0.05, 24), mats.woodWarm, [0, 0.025, 0]);
      const glassMat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(spec.primaryHex),
        roughness: 0.12,
        metalness: 0.05,
        transmission: 0.45,
        transparent: true,
        opacity: 0.85,
      });
      const g = new THREE.Group();
      g.position.set(0, 0.05, 0);
      bodyGroup.add(g);
      const profile = [
        new THREE.Vector2(0.01, 0),
        new THREE.Vector2(0.28, 0.02),
        new THREE.Vector2(0.28, 0.65),
        new THREE.Vector2(0.09, 0.96),
        new THREE.Vector2(0.09, 1.24),
        new THREE.Vector2(0.115, 1.28),
      ];
      addShadowMesh(g, new THREE.LatheGeometry(profile, 24), glassMat);
      for (let r = 0; r < 2; r++) {
        const ring = addShadowMesh(g, new THREE.TorusGeometry(0.12 + r * 0.05, 0.01, 8, 22), mats.accentGlow, [0, 1.32 + r * 0.07, 0], [Math.PI / 2, 0, 0]);
        rig.toneHoles.push(ring);
      }
    } else if (arch === 'ocarina-whistle') {
      // Ceramic Ocarina mounted cleanly on angled display peg stand at y=0, recessed finger holes
      rig.toneHoleAnim = 'y';
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.2, 0.24, 0.04, 18), mats.darkTrim, [0, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.02, 0.024, 0.56, 10), mats.darkTrim, [0, 0.3, 0]);
      const oc = new THREE.Group();
      oc.position.set(0, 0.68, 0);
      oc.rotation.set(0.25, 0, 0);
      bodyGroup.add(oc);
      addShadowMesh(oc, new THREE.SphereGeometry(0.34, 22, 18), mats.primary, [0, 0, 0], [0, 0, 0], [1.4, 0.65, 0.92]);
      addShadowMesh(oc, new THREE.CylinderGeometry(0.048, 0.064, 0.3, 12), mats.secondary, [0, -0.02, 0.36], [Math.PI / 2, 0, 0]);
      for (let h = 0; h < 6; h++) {
        const hx = -0.22 + h * 0.088;
        const hz = (h % 2 - 0.5) * 0.14;
        const hole = addShadowMesh(oc, new THREE.CylinderGeometry(0.026, 0.026, 0.02, 12), mats.darkTrim, [hx, 0.21, hz]);
        rig.toneHoles.push(hole);
      }
      trackAccent(addShadowMesh(oc, new THREE.TorusGeometry(0.052, 0.008, 8, 16), mats.accentGlow, [0, -0.02, 0.51]));
    } else if (arch === 'shehnai') {
      // Flared conical double-reed pipe on stand with brass bell & crimson rings
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.2, 0.24, 0.04, 18), mats.darkTrim, [0, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.024, 0.38, 10), mats.darkTrim, [0, 0.2, 0]);
      const pipe = new THREE.Group();
      pipe.position.set(0, 0.88, 0);
      pipe.rotation.set(0, 0, -0.14);
      bodyGroup.add(pipe);
      addShadowMesh(pipe, new THREE.CylinderGeometry(0.024, 0.068, 1.24, 16), mats.primary);
      addShadowMesh(pipe, new THREE.ConeGeometry(0.16, 0.24, 20, 1, false), mats.brassGold, [0, -0.68, 0]);
      for (let k = 0; k < 7; k++) {
        const hole = addShadowMesh(pipe, new THREE.CylinderGeometry(0.022, 0.022, 0.016, 12), mats.brassGold, [0, 0.42 - k * 0.12, 0.046], [Math.PI / 2, 0, 0]);
        rig.toneHoles.push(hole);
      }
      trackAccent(addShadowMesh(pipe, new THREE.TorusGeometry(0.048, 0.009, 8, 18), mats.accentGlow, [0, 0.52, 0], [Math.PI / 2, 0, 0]));
    } else {
      // Generic fallback woodwind on peg stand
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.2, 0.24, 0.04, 18), mats.darkTrim, [0, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.024, 0.4, 10), mats.darkTrim, [0, 0.21, 0]);
      const pipe = new THREE.Group();
      pipe.position.set(0, 0.9, 0);
      pipe.rotation.set(0, 0, -0.12);
      bodyGroup.add(pipe);
      addShadowMesh(pipe, new THREE.CylinderGeometry(0.036, 0.052, 1.28, 16), mats.primary);
      addShadowMesh(pipe, new THREE.ConeGeometry(0.11, 0.18, 16, 1, false), mats.secondary, [0, -0.68, 0]);
      for (let k = 0; k < 8; k++) {
        const hole = addShadowMesh(pipe, new THREE.CylinderGeometry(0.024, 0.024, 0.016, 12), mats.secondary, [0, 0.42 - k * 0.11, 0.048], [Math.PI / 2, 0, 0]);
        rig.toneHoles.push(hole);
      }
      trackAccent(addShadowMesh(pipe, new THREE.TorusGeometry(0.068, 0.009, 8, 18), mats.accentGlow, [0, -0.62, 0], [Math.PI / 2, 0, 0]));
    }
    rig.baseFootprintRadius = 0.95;
    rig.baseHeight = 1.7;
  }

  // =========================================================================
  // 8. SYNTH LEADS, KEYTAR, TB-303 BASS, PADS, FX, CRYSTAL, RETRO CHIPS
  // =========================================================================
  else if (arch === 'keytar') {
    rig.fretAxis = 'x';
    const kGroup = new THREE.Group();
    kGroup.position.set(0, 0.82, 0);
    kGroup.rotation.set(-0.14, 0, 0.24);
    bodyGroup.add(kGroup);
    addShadowMesh(kGroup, new THREE.BoxGeometry(1.12, 0.46, 0.12), mats.primary, [0.18, 0, 0]);
    addShadowMesh(kGroup, new THREE.BoxGeometry(0.76, 0.14, 0.09), mats.darkTrim, [-0.68, 0.12, 0]);
    buildKeyboardBank(kGroup, rig.keys, mats.ivory, mats.darkTrim, mats.accentGlow, 0.98, 0.04, 0.09, 12);
    rig.fretMarker = trackAccent(addShadowMesh(kGroup, new THREE.BoxGeometry(0.09, 0.16, 0.11), mats.accentGlow, [-0.68, 0.12, 0]));
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.68, 0.04, 0.55), mats.darkTrim, [0, 0.02, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.024, 0.032, 0.78, 10), mats.darkTrim, [0.06, 0.41, -0.06]);
    rig.baseFootprintRadius = 1.0;
    rig.baseHeight = 1.65;
  } else if (arch === 'synth-bass-303') {
    // Silver TB-303 Bassline Wedge + Step LEDs + Cutoff/Resonance Pots + Orbiting Osc
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.38, 0.18, 0.84), mats.primary, [0, 0.48, 0], [0.22, 0, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.06, 0.24, 0.46, 12), mats.darkTrim, [0, 0.23, -0.08]);
    for (let k = 0; k < 6; k++) {
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.042, 0.046, 0.06, 12), mats.darkTrim, [-0.48 + k * 0.19, 0.62, -0.22], [0.22, 0, 0]);
    }
    for (let s = 0; s < 12; s++) {
      const btn = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.075, 0.04, 0.16), s % 3 === 0 ? mats.accentGlow : mats.ivory, [-0.52 + s * 0.095, 0.51, 0.2], [0.22, 0, 0]);
      rig.keys.push(btn);
    }
    const acidRing = trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.32, 0.024, 10, 32), mats.accentGlow, [0, 1.02, -0.1]));
    rig.rotors.push(acidRing);
    rig.oscillators.push(acidRing);
    rig.baseFootprintRadius = 0.95;
    rig.baseHeight = 1.45;
  } else if (arch === 'sfx-rain-crystal') {
    // Suspended Icicle Chime Rods + Rotating Faceted Crystal Cluster
    addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.68, 0.025, 10, 32), mats.secondary, [0, 1.56, 0], [Math.PI / 2, 0, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.022, 0.18, 1.56, 10), mats.darkTrim, [0, 0.78, -0.35]);
    const crystal = trackAccent(addShadowMesh(bodyGroup, new THREE.OctahedronGeometry(0.24, 0), mats.accentGlow, [0, 1.15, 0]));
    rig.oscillators.push(crystal);
    rig.rotors.push(crystal);
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2;
      const rodLen = 0.36 + (i % 4) * 0.16;
      const rod = addShadowMesh(
        bodyGroup,
        new THREE.CylinderGeometry(0.018, 0.008, rodLen, 6),
        i % 2 === 0 ? mats.secondary : mats.accentGlow,
        [Math.cos(ang) * 0.52, 1.52 - rodLen * 0.5, Math.sin(ang) * 0.52]
      );
      rig.malletBars.push(rod);
    }
    rig.baseFootprintRadius = 0.95;
    rig.baseHeight = 1.75;
  } else if (
    arch === 'synth-lead' ||
    arch === 'synth-pad' ||
    arch === 'synth-bass' ||
    arch === 'synth-brass' ||
    arch === 'synth-fx' ||
    arch === 'choir-stage' ||
    arch === 'orchestra-hit'
  ) {
    // Sleek futuristic hardware synth / resonant sculpture with pitch-reactive oscillators & orbits
    const baseW = arch === 'synth-pad' || arch === 'choir-stage' ? 1.68 : 1.48;
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(baseW, 0.16, 0.76), mats.primary, [0, 0.76, 0], [0.09, 0, 0]);
    // Angled control panel + knobs + OLED screen
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(baseW * 0.94, 0.04, 0.34), mats.darkTrim, [0, 0.86, -0.14], [0.16, 0, 0]);
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.46, 0.02, 0.16), mats.accentGlow, [0, 0.89, -0.14], [0.16, 0, 0]));
    buildKeyboardBank(bodyGroup, rig.keys, mats.ivory, mats.darkTrim, mats.accentGlow, baseW * 0.86, 0.81, 0.22, 16);

    // Pedestal stand
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.08, 0.26, 0.74, 14), mats.darkTrim, [0, 0.37, -0.05]);

    // Holographic pitch-reactive oscillators / crystal / harmonic rings above deck
    const coreY = 1.38;
    if (arch === 'synth-fx' || arch === 'orchestra-hit') {
      const geo = arch === 'orchestra-hit' ? new THREE.OctahedronGeometry(0.28, 1) : new THREE.IcosahedronGeometry(0.24, 0);
      const core = trackAccent(addShadowMesh(bodyGroup, geo, mats.accentGlow, [0, coreY, -0.1]));
      rig.oscillators.push(core);
      for (let r = 0; r < 3; r++) {
        const ring = addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.38 + r * 0.1, 0.014, 10, 32), mats.secondary, [0, coreY, -0.1], [r * 0.7, r * 1.1, 0]);
        rig.rotors.push(ring);
      }
    } else if (arch === 'choir-stage') {
      for (let p = -2; p <= 2; p++) {
        const orb = trackAccent(addShadowMesh(bodyGroup, new THREE.SphereGeometry(0.11 - Math.abs(p) * 0.012, 16, 16), mats.accentGlow, [p * 0.26, coreY - Math.abs(p) * 0.06, -0.16]));
        rig.oscillators.push(orb);
      }
    } else {
      const centerOsc = trackAccent(addShadowMesh(bodyGroup, new THREE.TorusKnotGeometry(0.19, 0.048, 64, 12, 2, (variant % 3) + 2), mats.accentGlow, [0, coreY, -0.12]));
      rig.rotors.push(centerOsc);
      rig.oscillators.push(centerOsc);
      for (let b = 0; b < 8; b++) {
        const bar = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.06, 0.28, 0.06), mats.secondary, [-0.56 + b * 0.16, 1.05, -0.26]);
        rig.malletBars.push(bar);
      }
    }
    rig.baseFootprintRadius = 1.1;
    rig.baseHeight = 1.85;
  }

  // =========================================================================
  // 8B. RETRO SOUND CHIPS & HARDWARE SYNTH MODULES
  // =========================================================================
  else if (
    arch === 'chip-c64-sid' ||
    arch === 'chip-sega-ym2612' ||
    arch === 'chip-opl3-ymf262' ||
    arch === 'chip-nes-2a03' ||
    arch === 'chip-nes-drums' ||
    arch === 'chip-nes-dpcm-piano' ||
    arch === 'chip-nes-triangle' ||
    arch === 'chip-dmg-gameboy' ||
    arch === 'chip-virtual-dac'
  ) {
    if (arch === 'chip-c64-sid') {
      // C64 Breadbin Chassis + Key Matrix + Exposed 28-Pin Gold SID IC & Oscillator
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.58, 0.2, 0.88), mats.primary, [0, 0.42, 0], [0.16, 0, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.08, 0.24, 0.36, 12), mats.darkTrim, [0, 0.18, -0.1]);
      for (let r = 0; r < 3; r++) {
        for (let k = 0; k < 10; k++) {
          const cap = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.095, 0.04, 0.095), mats.secondary, [-0.56 + k * 0.125, 0.54 - r * 0.025, 0.08 + r * 0.13], [0.16, 0, 0]);
          if (r === 0) rig.keys.push(cap);
        }
      }
      // Exposed SID DIP-28 chip + gold pin rails + floating filter ring
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.46, 0.07, 0.22), mats.darkTrim, [-0.28, 0.62, -0.22], [0.16, 0, 0]);
      for (let p = 0; p < 7; p++) {
        addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.024, 0.04, 0.28), mats.brassGold, [-0.46 + p * 0.06, 0.6, -0.22], [0.16, 0, 0]);
      }
      const sidOsc = trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.24, 0.022, 10, 28), mats.accentGlow, [0.32, 0.88, -0.18]));
      rig.rotors.push(sidOsc);
      rig.oscillators.push(sidOsc);
    } else if (arch === 'chip-sega-ym2612') {
      // 16-Bit Sega Genesis FM Deck + Cartridge + 6 Operator Towers
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.48, 0.2, 1.02), mats.primary, [0, 0.36, 0], [0.12, 0, 0]);
      addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.32, 0.035, 10, 28), mats.secondary, [0, 0.48, 0.04], [Math.PI / 2 + 0.12, 0, 0]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.56, 0.36, 0.14), mats.darkTrim, [0, 0.64, -0.06]);
      trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.48, 0.16, 0.15), mats.accentGlow, [0, 0.68, -0.06]));
      for (let op = 0; op < 6; op++) {
        const tower = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.11, 0.26, 0.11), op % 2 === 0 ? mats.secondary : mats.accentGlow, [-0.48 + op * 0.19, 0.92, -0.28]);
        rig.malletBars.push(tower);
      }
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.06, 0.22, 0.3, 12), mats.darkTrim, [0, 0.15, 0]);
    } else if (arch === 'chip-opl3-ymf262') {
      // Gold-Traced SoundBlaster / AdLib OPL3 ISA Sound Card on Display Dock
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.95, 0.1, 0.46), mats.darkTrim, [0, 0.05, 0]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.52, 0.84, 0.06), mats.primary, [0, 0.62, 0]);
      // Brass ISA bracket & edge connector fingers
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.08, 0.98, 0.12), mats.secondary, [-0.78, 0.62, 0]);
      for (let f = 0; f < 10; f++) {
        addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.055, 0.08, 0.07), mats.brassGold, [-0.48 + f * 0.088, 0.16, 0]);
      }
      // YMF262 + YAC512 QFP chips & silver crystal oscillator
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.3, 0.3, 0.08), mats.darkTrim, [-0.18, 0.68, 0.04]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.22, 0.22, 0.08), mats.darkTrim, [0.22, 0.68, 0.04]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.06, 0.06, 0.18, 12), mats.secondary, [0.52, 0.72, 0.04], [Math.PI / 2, 0, 0]);
      for (let b = 0; b < 8; b++) {
        const eq = trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.08, 0.22, 0.05), mats.accentGlow, [-0.48 + b * 0.14, 1.22, 0]));
        rig.malletBars.push(eq);
      }
    } else if (arch === 'chip-nes-2a03') {
      // Two-Tone 8-Bit Console Deck + Controller Pad + 5 APU Channel Columns
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.42, 0.36, 0.92), mats.primary, [0, 0.42, -0.05]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.56, 0.37, 0.93), mats.darkTrim, [0.22, 0.42, -0.05]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.72, 0.12, 0.34), mats.secondary, [-0.22, 0.2, 0.56]);
      for (let ch = 0; ch < 5; ch++) {
        const col = trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.14, 0.3, 0.14), ch < 2 ? mats.accentGlow : mats.secondary, [-0.48 + ch * 0.24, 0.82, -0.1]));
        rig.malletBars.push(col);
      }
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.08, 0.24, 0.24, 12), mats.darkTrim, [0, 0.12, -0.05]);
    } else if (arch === 'chip-nes-drums') {
      // Physical-Digital Hybrid NES 2A03 Noise Drum Kit (Famicom crimson/silver shell + glowing LFSR digital drumheads & pads)
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(1.18, 1.24, 0.06, 32), mats.darkTrim, [0, 0.03, 0]);
      // Hybrid Acoustic Kick with digital pixelated LFSR grille ring
      const kick = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.42, 0.42, 0.46, 26), mats.primary, [0, 0.48, 0.04], [Math.PI / 2, 0, 0]);
      addShadowMesh(kick, new THREE.CylinderGeometry(0.4, 0.4, 0.48, 26), mats.drumHead);
      trackAccent(addShadowMesh(kick, new THREE.BoxGeometry(0.38, 0.03, 0.12), mats.accentGlow, [0, 0.245, 0]));
      trackAccent(addShadowMesh(kick, new THREE.BoxGeometry(0.12, 0.03, 0.38), mats.accentGlow, [0, 0.245, 0]));
      rig.drumPieces.kick.push(kick);

      // Snare drum on chrome stand + red NES controller button accents
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.16, 0.66, 8), mats.secondary, [-0.52, 0.35, 0.32]);
      const snare = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.24, 0.24, 0.14, 20), mats.secondary, [-0.52, 0.72, 0.32], [0.18, 0, 0.12]);
      addShadowMesh(snare, new THREE.CylinderGeometry(0.23, 0.23, 0.15, 20), mats.drumHead);
      trackAccent(addShadowMesh(snare, new THREE.TorusGeometry(0.245, 0.012, 8, 20), mats.accentGlow, [0, 0.075, 0], [Math.PI / 2, 0, 0]));
      rig.drumPieces.snare.push(snare);

      // Dual octagonal digital-hybrid rack toms connected via Famicom T-rack
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.022, 0.022, 0.34, 8), mats.secondary, [0, 0.88, 0.02]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.56, 0.036, 0.036), mats.secondary, [0, 1.04, 0.02]);
      const tomH = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.19, 0.19, 0.14, 8), mats.darkTrim, [-0.26, 1.08, 0.04], [0.42, 0, 0.08]);
      trackAccent(addShadowMesh(tomH, new THREE.CylinderGeometry(0.15, 0.15, 0.15, 8), mats.accentGlow));
      rig.drumPieces['tom-high'].push(tomH);

      const tomM = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.21, 0.21, 0.16, 8), mats.darkTrim, [0.26, 1.06, 0.04], [0.42, 0, -0.08]);
      trackAccent(addShadowMesh(tomM, new THREE.CylinderGeometry(0.17, 0.17, 0.17, 8), mats.accentGlow));
      rig.drumPieces['tom-mid'].push(tomM);

      // Floor tom on legs
      [[-0.2, -0.15], [0.2, -0.15], [0, 0.22]].forEach(([lx, lz]) => {
        addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.012, 0.012, 0.5, 6), mats.secondary, [0.64 + lx, 0.28, 0.24 + lz]);
      });
      const tomL = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.27, 0.27, 0.4, 20), mats.primary, [0.64, 0.56, 0.24]);
      addShadowMesh(tomL, new THREE.CylinderGeometry(0.26, 0.26, 0.41, 20), mats.drumHead);
      rig.drumPieces['tom-low'].push(tomL);

      // Hi-hat + stepped digital-alloy Crash cymbal + Cartridge noise rack
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.024, 1.12, 8), mats.secondary, [-0.82, 0.58, 0.2]);
      const hihat = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.22, 0.22, 0.025, 16), mats.brassGold, [-0.82, 1.12, 0.2]);
      rig.drumPieces.hihat.push(hihat);

      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.016, 0.022, 1.36, 8), mats.secondary, [0.74, 0.68, -0.16]);
      const crash = addShadowMesh(bodyGroup, new THREE.ConeGeometry(0.36, 0.055, 16), mats.brassGold, [0.74, 1.36, -0.16], [0.22, 0, 0.14]);
      trackAccent(addShadowMesh(crash, new THREE.TorusGeometry(0.35, 0.008, 8, 16), mats.accentGlow, [0, -0.02, 0], [Math.PI / 2, 0, 0]));
      rig.drumPieces.crash.push(crash);
      rig.drumPieces.ride.push(crash);

      // Rear NES 4-bit LFSR Shift-Register LED Sequencer Matrix Bar
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.92, 0.22, 0.12), mats.darkTrim, [0, 1.4, -0.3]);
      for (let b = 0; b < 6; b++) {
        const stepLed = trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.11, 0.12, 0.04), mats.accentGlow, [-0.34 + b * 0.136, 1.4, -0.23]));
        rig.malletBars.push(stepLed);
        if (b === 5) rig.drumPieces.perc.push(stepLed);
      }
      rig.baseFootprintRadius = 1.35;
      rig.baseHeight = 1.65;
    } else if (arch === 'chip-nes-dpcm-piano') {
      // Physical-Digital Hybrid NES 2A03 DPCM 1-Bit Delta Sampler Piano
      const w = 1.64;
      const h = 1.34;
      // Two-tone Famicom grey & crimson upright/sampler cabinet grounded at y=0
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(w, h, 0.48), mats.primary, [0, h * 0.5, -0.08]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(w + 0.06, 0.08, 0.52), mats.secondary, [0, h + 0.04, -0.06]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(w * 0.94, 0.12, 0.42), mats.secondary, [0, 0.72, 0.28]);
      // Side crimson cheek blocks & pedal bar
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.08, 0.2, 0.46), mats.secondary, [-w * 0.47, 0.82, 0.2]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.08, 0.2, 0.46), mats.secondary, [w * 0.47, 0.82, 0.2]);
      for (let p = -1; p <= 1; p++) {
        addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.05, 0.03, 0.12), mats.brassGold, [p * 0.1, 0.06, 0.2]);
      }
      // Physical piano hammers & ivory/ebony keyboard
      for (let i = 0; i < 12; i++) {
        const hx = -w * 0.36 + (i / 11) * w * 0.72;
        const hm = addShadowMesh(bodyGroup, new THREE.SphereGeometry(0.026, 8, 8), mats.ivory, [hx, 0.96, 0.18]);
        rig.hammers.push(hm);
      }
      buildKeyboardBank(bodyGroup, rig.keys, mats.ivory, mats.darkTrim, mats.accentGlow, w * 0.88, 0.79, 0.34, 18);
      // Integrated Digital 1-Bit DPCM Sampler Deck on upper front panel: dual spin data reels + 1-bit delta waveform LED bars + cartridge bay
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.42, 0.32, 0.06), mats.darkTrim, [0, 1.18, 0.15]);
      [-0.48, 0.48].forEach((rx) => {
        const reel = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.11, 0.11, 0.04, 16), mats.secondary, [rx, 1.18, 0.19], [Math.PI / 2, 0, 0]);
        addShadowMesh(reel, new THREE.BoxGeometry(0.18, 0.035, 0.03), mats.accentGlow);
        rig.rotors.push(reel);
      });
      for (let s = 0; s < 8; s++) {
        const dBar = trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.048, 0.16, 0.03), mats.accentGlow, [-0.21 + s * 0.06, 1.18, 0.19]));
        rig.malletBars.push(dBar);
      }
      // Top Famicom Sample Cartridge Bay
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.46, 0.24, 0.12), mats.secondary, [0, h + 0.16, -0.08]);
      trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.38, 0.12, 0.13), mats.accentGlow, [0, h + 0.18, -0.08]));
      rig.baseFootprintRadius = 1.15;
      rig.baseHeight = 1.65;
    } else if (arch === 'chip-nes-triangle') {
      // Physical-Digital Hybrid NES Triangle Bass (crimson precision bass on A-frame stand + glowing digital triangle-wave sub-cab)
      const gGroup = new THREE.Group();
      gGroup.position.set(-0.22, 0.74, 0);
      gGroup.rotation.set(-0.16, 0.12, -0.2);
      bodyGroup.add(gGroup);
      const bodyShape = buildGuitarShape('bass');
      const bGeo = new THREE.ExtrudeGeometry(bodyShape, { depth: 0.09, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.018, bevelSegments: 3 });
      bGeo.center();
      addShadowMesh(gGroup, bGeo, mats.primary, [0, -0.1, 0]);
      addShadowMesh(gGroup, new THREE.BoxGeometry(0.11, 1.24, 0.06), mats.woodWarm, [0, 0.96, 0.01]);
      addShadowMesh(gGroup, new THREE.BoxGeometry(0.115, 1.18, 0.02), mats.darkTrim, [0, 0.96, 0.045]);
      for (let s = 0; s < 4; s++) {
        rig.strings.push(addShadowMesh(gGroup, new THREE.CylinderGeometry(0.005, 0.005, 1.82, 6), mats.secondary, [-0.036 + s * 0.024, 0.68, 0.078]));
      }
      rig.fretMarker = trackAccent(addShadowMesh(gGroup, new THREE.TorusGeometry(0.072, 0.012, 10, 20), mats.accentGlow, [0, 0.74, 0.04], [Math.PI / 2, 0, 0]));
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.68, 0.04, 0.54), mats.darkTrim, [-0.22, 0.02, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.022, 0.92, 8), mats.darkTrim, [-0.22, 0.46, -0.18], [0.16, 0, 0]);
      // Digital 4-bit Triangle Wave Bass Sub-Cab beside the bass
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.64, 0.82, 0.46), mats.darkTrim, [0.54, 0.41, -0.24]);
      const triCore = trackAccent(addShadowMesh(bodyGroup, new THREE.ConeGeometry(0.2, 0.3, 3), mats.accentGlow, [0.54, 0.54, 0.01], [Math.PI / 2, 0, 0]));
      rig.oscillators.push(triCore);
      rig.baseFootprintRadius = 1.1;
      rig.baseHeight = 1.95;
    } else if (arch === 'chip-dmg-gameboy') {
      // Upright Classic Handheld Console + Glowing Matrix Screen + D-Pad & A/B Buttons
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.92, 1.46, 0.28), mats.primary, [0, 0.78, 0], [-0.14, 0, 0]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.72, 0.54, 0.04), mats.darkTrim, [0, 1.12, 0.11], [-0.14, 0, 0]);
      const screen = trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.54, 0.4, 0.025), mats.accentGlow, [0, 1.12, 0.13], [-0.14, 0, 0]));
      rig.oscillators.push(screen);
      // Cross D-pad & A/B buttons
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.22, 0.07, 0.06), mats.darkTrim, [-0.22, 0.56, 0.18], [-0.14, 0, 0]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.07, 0.22, 0.06), mats.darkTrim, [-0.22, 0.56, 0.18], [-0.14, 0, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.055, 0.055, 0.05, 14), mats.secondary, [0.18, 0.52, 0.19], [Math.PI / 2 - 0.14, 0, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.055, 0.055, 0.05, 14), mats.secondary, [0.3, 0.6, 0.18], [Math.PI / 2 - 0.14, 0, 0]);
      for (let b = 0; b < 4; b++) {
        const bar = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.09, 0.24, 0.03), mats.darkTrim, [-0.18 + b * 0.12, 1.1, 0.15], [-0.14, 0, 0]);
        rig.malletBars.push(bar);
      }
    } else {
      // Virtual DAC / PCM Sampler Rackmount with Dual Spinning Data Reels + Waveform Bars
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.62, 0.66, 0.72), mats.primary, [0, 0.56, 0]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.48, 0.52, 0.04), mats.darkTrim, [0, 0.56, 0.36]);
      [-0.44, 0.44].forEach((rx) => {
        const reel = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.2, 0.2, 0.05, 18), mats.secondary, [rx, 0.62, 0.4], [Math.PI / 2, 0, 0]);
        addShadowMesh(reel, new THREE.BoxGeometry(0.34, 0.06, 0.04), mats.accentGlow);
        rig.rotors.push(reel);
      });
      for (let w = 0; w < 8; w++) {
        const bar = trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.045, 0.22, 0.03), mats.accentGlow, [-0.18 + w * 0.052, 0.56, 0.39]));
        rig.malletBars.push(bar);
      }
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.4, 0.06, 0.58), mats.darkTrim, [0, 0.03, 0]);
    }
    rig.baseFootprintRadius = 1.05;
    rig.baseHeight = 1.65;
  }

  // =========================================================================
  // 9. ETHNIC (KALIMBA, BAGPIPE) & PERCUSSIVE
  // =========================================================================
  else if (arch === 'kalimba') {
    // Tabletop wooden easel stand under Kalimba
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.66, 0.04, 0.48), mats.darkTrim, [0, 0.02, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.022, 0.026, 0.44, 10), mats.darkTrim, [0, 0.24, -0.06]);

    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.86, 0.22, 0.96), mats.primary, [0, 0.56, 0], [0.22, 0, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.14, 0.14, 0.04, 20), mats.darkTrim, [0, 0.67, 0.08], [0.22, 0, 0]);
    for (let t = 0; t < 11; t++) {
      const centerDist = Math.abs(t - 5);
      const len = 0.52 - centerDist * 0.045;
      const tine = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.045, 0.016, len), mats.secondary, [-0.3 + t * 0.06, 0.72, -0.1 + len * 0.2], [0.22, 0, 0]);
      rig.malletBars.push(tine);
    }
    trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.145, 0.008, 8, 22), mats.accentGlow, [0, 0.69, 0.08], [Math.PI / 2 + 0.22, 0, 0]));
    rig.baseFootprintRadius = 0.85;
    rig.baseHeight = 1.15;
  } else if (arch === 'bagpipe') {
    // Teardrop tartan leather bag mounted on stage cradle stand + drones & chanter
    rig.toneHoleAnim = 'scale';
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.24, 0.28, 0.04, 18), mats.darkTrim, [0, 0.02, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.024, 0.03, 0.44, 10), mats.darkTrim, [0, 0.24, 0]);
    const bagProfile = [
      new THREE.Vector2(0.02, -0.36),
      new THREE.Vector2(0.26, -0.24),
      new THREE.Vector2(0.32, 0.02),
      new THREE.Vector2(0.22, 0.26),
      new THREE.Vector2(0.08, 0.4),
    ];
    const bagGeo = new THREE.LatheGeometry(bagProfile, 22);
    bagGeo.rotateZ(-1.1);
    const bag = addShadowMesh(bodyGroup, bagGeo, mats.primary, [-0.04, 0.66, 0]);
    rig.bellows = bag;
    for (let d = 0; d < 3; d++) {
      const angle = -0.35 + d * 0.24;
      const drone = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.03, 0.024, 1.0 - d * 0.12, 12), mats.woodWarm, [-0.24 + d * 0.13, 1.18, -0.05], [0, 0, angle]);
      addShadowMesh(drone, new THREE.TorusGeometry(0.032, 0.008, 8, 14), mats.ivory, [0, 0.25, 0], [Math.PI / 2, 0, 0]);
      rig.toneHoles.push(drone);
    }
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.024, 0.042, 0.66, 12), mats.darkTrim, [0.36, 0.54, 0.16], [0.25, 0, -0.35]);
    trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.09, 0.01, 8, 18), mats.accentGlow, [-0.1, 1.56, -0.05], [Math.PI / 2, 0, 0]));
    rig.baseFootprintRadius = 0.95;
    rig.baseHeight = 1.85;
  } else if (arch === 'hand-bell') {
    // Velvet-topped wooden bell stand with upright bells resting by their handles
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.76, 0.06, 0.44), mats.woodWarm, [0, 0.03, 0]);
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.02, 0.024, 0.46, 10), mats.darkTrim, [0, 0.26, -0.14]);
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.66, 0.04, 0.06), mats.darkTrim, [0, 0.48, -0.14]);
    const count = spec.program1 === 114 ? 2 : 1; // Agogo twin bells
    for (let i = 0; i < count; i++) {
      const bx = count === 2 ? (i === 0 ? -0.2 : 0.2) : 0;
      const bell = new THREE.Group();
      bell.position.set(bx, 0.5, 0);
      const profile = [new THREE.Vector2(0.02, 0.42), new THREE.Vector2(0.14, 0.34), new THREE.Vector2(0.24, 0.06), new THREE.Vector2(0.28, 0)];
      addShadowMesh(bell, new THREE.LatheGeometry(profile, 24), mats.primary, [0, -0.42, 0], [0, 0, i === 0 && count === 2 ? 0.16 : -0.16]);
      addShadowMesh(bell, new THREE.CylinderGeometry(0.032, 0.042, 0.34, 10), mats.woodWarm, [0, 0.16, 0]);
      bodyGroup.add(bell);
      rig.malletBars.push(bell);
    }
    trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.28, 0.009, 8, 24), mats.accentGlow, [0, 0.08, 0], [Math.PI / 2, 0, 0]));
    rig.baseFootprintRadius = 0.8;
    rig.baseHeight = 1.2;
  } else if (arch === 'steel-drum') {
    const pan = new THREE.LatheGeometry([new THREE.Vector2(0.01, 0.22), new THREE.Vector2(0.45, 0.14), new THREE.Vector2(0.66, 0.4), new THREE.Vector2(0.68, 0.56)], 28);
    addShadowMesh(bodyGroup, pan, mats.primary, [0, 0.56, 0], [0.22, 0, 0]);
    for (let z = 0; z < 10; z++) {
      const a = (z / 10) * Math.PI * 2;
      const zone = addShadowMesh(bodyGroup, new THREE.SphereGeometry(0.12, 12, 12), mats.secondary, [Math.cos(a) * 0.36, 0.82 - Math.sin(a) * 0.08, Math.sin(a) * 0.34], [0, 0, 0], [1, 0.25, 1]);
      rig.malletBars.push(zone);
    }
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.025, 0.22, 0.68, 10), mats.darkTrim, [0, 0.34, 0]);
    trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.68, 0.018, 8, 32), mats.accentGlow, [0, 1.06, -0.1], [Math.PI / 2 + 0.22, 0, 0]));
    rig.baseFootprintRadius = 0.95;
    rig.baseHeight = 1.45;
  } else if (arch === 'woodblock') {
    for (let i = 0; i < 2; i++) {
      const wb = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.62 - i * 0.1, 0.24, 0.32), mats.primary, [i === 0 ? -0.34 : 0.34, 0.72, 0]);
      addShadowMesh(wb, new THREE.BoxGeometry(0.46 - i * 0.08, 0.06, 0.33), mats.darkTrim, [0, 0.04, 0]);
      rig.malletBars.push(wb);
    }
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.025, 0.18, 0.62, 10), mats.darkTrim, [0, 0.31, 0]);
    trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.95, 0.025, 0.025), mats.accentGlow, [0, 0.56, 0]));
    rig.baseFootprintRadius = 0.85;
    rig.baseHeight = 1.1;
  } else if (arch === 'taiko-tom') {
    const isTaiko = spec.program1 === 117;
    const drum = new THREE.Group();
    drum.position.set(0, 0.78, 0);
    drum.rotation.set(isTaiko ? 0.55 : 0.3, 0, 0);
    bodyGroup.add(drum);
    addShadowMesh(drum, new THREE.CylinderGeometry(0.46, 0.44, 0.68, 24), mats.primary);
    addShadowMesh(drum, new THREE.CylinderGeometry(0.47, 0.47, 0.05, 24), mats.drumHead, [0, 0.34, 0]);
    addShadowMesh(drum, new THREE.CylinderGeometry(0.45, 0.45, 0.05, 24), mats.drumHead, [0, -0.34, 0]);
    rig.malletBars.push(drum);
    addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.9, 0.08, 0.62), mats.woodWarm, [0, 0.04, 0]);
    trackAccent(addShadowMesh(drum, new THREE.TorusGeometry(0.48, 0.018, 8, 28), mats.accentGlow, [0, 0.34, 0], [Math.PI / 2, 0, 0]));
    rig.baseFootprintRadius = 0.9;
    rig.baseHeight = 1.35;
  } else if (arch === 'synth-drum') {
    for (let i = 0; i < 4; i++) {
      const ang = (i / 4) * Math.PI * 0.8 - 0.9;
      const pad = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.28, 0.28, 0.07, 6), mats.primary, [Math.sin(ang) * 0.62, 0.78 + (i % 2) * 0.14, Math.cos(ang) * 0.15], [0.45, 0, 0]);
      trackAccent(addShadowMesh(pad, new THREE.CylinderGeometry(0.22, 0.22, 0.02, 6), mats.accentGlow, [0, 0.04, 0]));
      rig.malletBars.push(pad);
    }
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.04, 0.24, 0.78, 12), mats.darkTrim, [0, 0.39, 0]);
    rig.baseFootprintRadius = 0.95;
    rig.baseHeight = 1.3;
  } else if (arch === 'cymbal') {
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.025, 0.22, 1.12, 10), mats.darkTrim, [0, 0.56, 0]);
    const cym = new THREE.Group();
    cym.position.set(0, 1.12, 0);
    addShadowMesh(cym, new THREE.ConeGeometry(0.62, 0.11, 28, 1, true), mats.primary, [0, 0, 0]);
    addShadowMesh(cym, new THREE.SphereGeometry(0.11, 16, 12), mats.brassGold, [0, 0.04, 0], [0, 0, 0], [1, 0.45, 1]);
    bodyGroup.add(cym);
    rig.malletBars.push(cym);
    rig.rotors.push(cym);
    trackAccent(addShadowMesh(cym, new THREE.TorusGeometry(0.61, 0.014, 8, 32), mats.accentGlow, [0, -0.05, 0], [Math.PI / 2, 0, 0]));
    rig.baseFootprintRadius = 0.85;
    rig.baseHeight = 1.35;
  }

  // =========================================================================
  // 10. SOUND EFFECTS (121-128)
  // =========================================================================
  else if (
    arch === 'sfx-fret-breath' ||
    arch === 'sfx-breath-mic' ||
    arch === 'sfx-seashore' ||
    arch === 'sfx-bird' ||
    arch === 'sfx-telephone' ||
    arch === 'sfx-helicopter' ||
    arch === 'sfx-applause' ||
    arch === 'sfx-gunshot'
  ) {
    if (arch === 'sfx-helicopter') {
      rig.isFloorGrounded = false;
      const heli = new THREE.Group();
      heli.position.set(0, 0.92, 0);
      bodyGroup.add(heli);
      addShadowMesh(heli, new THREE.SphereGeometry(0.38, 18, 16), mats.primary, [0, 0, 0], [0, 0, 0], [1.45, 0.85, 0.9]);
      addShadowMesh(heli, new THREE.CylinderGeometry(0.05, 0.08, 0.95, 10), mats.secondary, [-0.68, 0.06, 0], [0, 0, Math.PI / 2]);
      const rotorHub = new THREE.Group();
      rotorHub.position.set(0, 0.38, 0);
      addShadowMesh(rotorHub, new THREE.BoxGeometry(1.88, 0.025, 0.12), mats.secondary);
      addShadowMesh(rotorHub, new THREE.BoxGeometry(0.12, 0.025, 1.88), mats.secondary);
      heli.add(rotorHub);
      rig.rotors.push(rotorHub);
      const tailRotor = addShadowMesh(heli, new THREE.BoxGeometry(0.03, 0.36, 0.08), mats.accentGlow, [-1.14, 0.08, 0.08]);
      rig.rotors.push(tailRotor);
      trackAccent(addShadowMesh(heli, new THREE.BoxGeometry(0.42, 0.14, 0.32), mats.accentGlow, [0.22, 0.05, 0]));
    } else if (arch === 'sfx-telephone') {
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.76, 0.34, 0.62), mats.primary, [0, 0.28, 0]);
      const handset = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.08, 0.08, 0.86, 12), mats.primary, [0, 0.62, 0], [0, 0, Math.PI / 2]);
      rig.malletBars.push(handset);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.2, 0.2, 0.04, 20), mats.secondary, [0, 0.38, 0.28], [0.95, 0, 0]);
      trackAccent(addShadowMesh(bodyGroup, new THREE.SphereGeometry(0.09, 12, 12), mats.accentGlow, [-0.24, 0.48, -0.15]));
      trackAccent(addShadowMesh(bodyGroup, new THREE.SphereGeometry(0.09, 12, 12), mats.accentGlow, [0.24, 0.48, -0.15]));
    } else if (arch === 'sfx-bird') {
      const bird = new THREE.Group();
      bird.position.set(0, 0.88, 0);
      bodyGroup.add(bird);
      addShadowMesh(bird, new THREE.SphereGeometry(0.24, 16, 16), mats.primary, [0, 0, 0], [0, 0, 0], [1.25, 0.85, 0.85]);
      addShadowMesh(bird, new THREE.SphereGeometry(0.14, 14, 14), mats.primary, [0.26, 0.18, 0]);
      addShadowMesh(bird, new THREE.ConeGeometry(0.055, 0.16, 8), mats.brassGold, [0.42, 0.18, 0], [0, 0, -Math.PI / 2]);
      const wL = addShadowMesh(bird, new THREE.BoxGeometry(0.32, 0.03, 0.44), mats.secondary, [-0.04, 0.1, 0.24], [0.4, 0, 0]);
      const wR = addShadowMesh(bird, new THREE.BoxGeometry(0.32, 0.03, 0.44), mats.secondary, [-0.04, 0.1, -0.24], [-0.4, 0, 0]);
      rig.oscillators.push(wL, wR);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.035, 0.035, 0.85, 10), mats.woodWarm, [0, 0.42, 0]);
    } else if (arch === 'sfx-seashore') {
      for (let i = 0; i < 8; i++) {
        const wave = addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.25 + i * 0.09, 0.024, 10, 28, Math.PI), mats.primary, [0, 0.38 + (i % 3) * 0.14, -0.4 + i * 0.12]);
        rig.oscillators.push(wave);
      }
      trackAccent(addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.4, 0.06, 1.0), mats.accentGlow, [0, 0.05, 0]));
    } else if (arch === 'sfx-breath-mic') {
      // Studio Boom Condenser Microphone + Pop Filter + Breath Air Rings
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.025, 0.24, 0.92, 12), mats.darkTrim, [0, 0.46, 0]);
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.11, 0.11, 0.34, 16), mats.primary, [0, 1.04, 0]);
      addShadowMesh(bodyGroup, new THREE.SphereGeometry(0.13, 16, 16), mats.secondary, [0, 1.24, 0], [0, 0, 0], [1, 1.15, 1]);
      addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.2, 0.014, 8, 24), mats.darkTrim, [0, 1.18, 0.24]);
      for (let r = 0; r < 3; r++) {
        const puff = trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.14 + r * 0.07, 0.012, 8, 22), mats.accentGlow, [0, 1.22, 0.36 + r * 0.1]));
        rig.oscillators.push(puff);
      }
    } else if (arch === 'sfx-applause') {
      // Tiered Stage Clapper Paddles + Acoustic Diffuser Wall
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.24, 0.08, 0.56), mats.darkTrim, [0, 0.04, 0]);
      for (let i = 0; i < 6; i++) {
        const x = -0.45 + i * 0.18;
        const paddle = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.09, 0.38, 0.22), i % 2 === 0 ? mats.primary : mats.secondary, [x, 0.68 + (i % 2) * 0.12, 0], [0, 0, i % 2 === 0 ? 0.18 : -0.18]);
        rig.malletBars.push(paddle);
      }
      trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.56, 0.018, 8, 28), mats.accentGlow, [0, 0.72, 0], [Math.PI / 2, 0, 0]));
    } else if (arch === 'sfx-gunshot') {
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.08, 0.11, 0.92, 16), mats.secondary, [0.15, 0.85, 0], [0, 0, -Math.PI / 2]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.24, 0.46, 0.12), mats.woodWarm, [-0.3, 0.62, 0], [0, 0, 0.25]);
      const burst = trackAccent(addShadowMesh(bodyGroup, new THREE.ConeGeometry(0.26, 0.48, 8), mats.accentGlow, [0.76, 0.85, 0], [0, 0, -Math.PI / 2]));
      rig.oscillators.push(burst);
    } else {
      // Guitar Fret Noise neck slider block
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.24, 1.32, 0.08), mats.woodWarm, [0, 0.72, 0], [0, 0, -0.18]);
      for (let f = 0; f < 8; f++) {
        const bar = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.26, 0.025, 0.1), mats.secondary, [0.08 - f * 0.02, 0.34 + f * 0.14, 0], [0, 0, -0.18]);
        rig.malletBars.push(bar);
      }
      rig.fretMarker = trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.16, 0.018, 8, 24), mats.accentGlow, [0, 0.72, 0], [Math.PI / 2, 0, 0]));
    }
    rig.baseFootprintRadius = 1.05;
    rig.baseHeight = 1.5;
  }

  // =========================================================================
  // 11. CHANNEL 10 DRUM KITS (10 KITS)
  // =========================================================================
  else {
    const is808 = arch === 'drum-kit-808';
    const isElec = arch === 'drum-kit-electronic' || arch === 'drum-kit-sfx';
    const isOrch = arch === 'drum-kit-orchestra';

    // Stage rug / riser platform
    addShadowMesh(bodyGroup, new THREE.CylinderGeometry(1.18, 1.24, 0.06, 32), mats.darkTrim, [0, 0.03, 0]);

    if (is808 || isElec) {
      // Electronic Pad Kit / TR-808 Sequencer Workstation & Hexagonal Pads
      const consoleBox = addShadowMesh(bodyGroup, new THREE.BoxGeometry(1.36, 0.14, 0.62), mats.primary, [0, 0.56, 0.25], [0.22, 0, 0]);
      rig.drumPieces.kick.push(consoleBox);
      const stepColors = [0xef4444, 0xf97316, 0xeab308, 0xf8fafc];
      for (let s = 0; s < 8; s++) {
        const padMat = is808
          ? new THREE.MeshStandardMaterial({ color: stepColors[Math.floor(s / 2)], emissive: stepColors[Math.floor(s / 2)], emissiveIntensity: 0.3, roughness: 0.3 })
          : mats.accentGlow;
        const pad = addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.13, 0.04, 0.22), padMat, [-0.52 + s * 0.148, 0.66, 0.36], [0.22, 0, 0]);
        if (s < 2) rig.drumPieces.kick.push(pad);
        else if (s < 4) rig.drumPieces.snare.push(pad);
        else if (s < 6) rig.drumPieces.hihat.push(pad);
        else rig.drumPieces.perc.push(pad);
      }
      // Elevated hexagonal synth drum pads on chrome rack
      addShadowMesh(bodyGroup, new THREE.TorusGeometry(0.82, 0.024, 10, 24, Math.PI), mats.secondary, [0, 0.92, -0.15]);
      const hexGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.055, 6);
      const pL = addShadowMesh(bodyGroup, hexGeo, mats.secondary, [-0.62, 1.02, -0.12], [0.48, 0.2, 0]);
      const pM = addShadowMesh(bodyGroup, hexGeo, mats.secondary, [0, 1.14, -0.24], [0.48, 0, 0]);
      const pR = addShadowMesh(bodyGroup, hexGeo, mats.secondary, [0.62, 1.02, -0.12], [0.48, -0.2, 0]);
      rig.drumPieces['tom-high'].push(pL);
      rig.drumPieces['tom-mid'].push(pM);
      rig.drumPieces['tom-low'].push(pR);
      const cymL = addShadowMesh(bodyGroup, new THREE.ConeGeometry(0.32, 0.05, 18), mats.accentGlow, [-0.88, 1.32, -0.2]);
      const cymR = addShadowMesh(bodyGroup, new THREE.ConeGeometry(0.36, 0.05, 18), mats.brassGold, [0.88, 1.32, -0.2]);
      rig.drumPieces.crash.push(cymL);
      rig.drumPieces.ride.push(cymR);
      trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(1.18, 0.018, 8, 36), mats.accentGlow, [0, 0.06, 0], [Math.PI / 2, 0, 0]));
    } else {
      // Full Acoustic / Jazz / Power / Room / Brush / Orchestra Drum Kit
      const kickSize = isOrch ? 0.56 : 0.44;
      const kick = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(kickSize, kickSize, 0.46, 28), mats.primary, [0, kickSize + 0.06, 0.06], [Math.PI / 2, 0, 0]);
      addShadowMesh(kick, new THREE.CylinderGeometry(kickSize * 0.96, kickSize * 0.96, 0.48, 28), mats.drumHead);
      rig.drumPieces.kick.push(kick);

      // Snare drum + basket stand
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.16, 0.66, 8), mats.secondary, [-0.52, 0.35, 0.34]);
      const snare = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.24, 0.24, 0.14, 20), mats.secondary, [-0.52, 0.72, 0.34], [0.16, 0, 0.12]);
      addShadowMesh(snare, new THREE.CylinderGeometry(0.23, 0.23, 0.15, 20), mats.drumHead);
      rig.drumPieces.snare.push(snare);

      // Hi-hat stand + dual cymbals
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.018, 0.025, 1.12, 8), mats.secondary, [-0.82, 0.58, 0.22]);
      const hihat = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.22, 0.22, 0.025, 20), mats.brassGold, [-0.82, 1.12, 0.22]);
      rig.drumPieces.hihat.push(hihat);

      // Kick drum tom-mount post & T-arms + Rack toms + Floor tom
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.022, 0.022, 0.3, 8), mats.secondary, [0, kickSize * 2 - 0.04, 0.02]);
      addShadowMesh(bodyGroup, new THREE.BoxGeometry(0.46, 0.032, 0.032), mats.secondary, [0, 1.04, 0.02]);
      const tomH = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.18, 0.18, 0.22, 18), mats.primary, [-0.22, 1.06, 0.02], [0.34, 0, 0.1]);
      addShadowMesh(tomH, new THREE.CylinderGeometry(0.17, 0.17, 0.23, 18), mats.drumHead);
      rig.drumPieces['tom-high'].push(tomH);

      const tomM = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.21, 0.21, 0.24, 18), mats.primary, [0.22, 1.04, 0.02], [0.34, 0, -0.1]);
      addShadowMesh(tomM, new THREE.CylinderGeometry(0.2, 0.2, 0.25, 18), mats.drumHead);
      rig.drumPieces['tom-mid'].push(tomM);

      // Floor tom legs
      [[-0.22, -0.16], [0.22, -0.16], [0, 0.24]].forEach(([lx, lz]) => {
        addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.012, 0.012, 0.5, 6), mats.secondary, [0.64 + lx, 0.28, 0.26 + lz]);
      });
      const tomL = addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.28, 0.28, 0.42, 20), mats.primary, [0.64, 0.56, 0.26]);
      addShadowMesh(tomL, new THREE.CylinderGeometry(0.27, 0.27, 0.43, 20), mats.drumHead);
      rig.drumPieces['tom-low'].push(tomL);

      // Crash & Ride cymbals on stands
      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.016, 0.022, 1.38, 8), mats.secondary, [-0.66, 0.7, -0.22]);
      const crash = addShadowMesh(bodyGroup, new THREE.ConeGeometry(0.36, 0.055, 22), mats.brassGold, [-0.66, 1.38, -0.22], [0.24, 0, -0.14]);
      rig.drumPieces.crash.push(crash);

      addShadowMesh(bodyGroup, new THREE.CylinderGeometry(0.016, 0.022, 1.24, 8), mats.secondary, [0.76, 0.64, -0.14]);
      const ride = addShadowMesh(bodyGroup, new THREE.ConeGeometry(0.42, 0.06, 22), mats.brassGold, [0.76, 1.26, -0.14], [0.2, 0, 0.14]);
      rig.drumPieces.ride.push(ride);

      // Cowbell / Orchestra Chime accent mounted on kick hoop
      const perc = addShadowMesh(bodyGroup, new THREE.ConeGeometry(0.09, 0.18, 4), mats.accentGlow, [0, kickSize * 2 + 0.06, 0.2]);
      rig.drumPieces.perc.push(perc);
      trackAccent(addShadowMesh(bodyGroup, new THREE.TorusGeometry(1.18, 0.01, 8, 36), mats.accentGlow, [0, 0.06, 0], [Math.PI / 2, 0, 0]));
    }
    rig.baseFootprintRadius = 1.35;
    rig.baseHeight = 1.65;
  }

  // Record base transforms on all articulatable children for clean spring-back interpolation
  bodyGroup.traverse((obj) => {
    obj.userData.basePos = obj.position.clone();
    obj.userData.baseRot = obj.rotation.clone();
    obj.userData.baseScale = obj.scale.clone();
  });

  // Apply realistic proportional scale factor
  root.scale.setScalar(spec.scaleFactor);
  return rig;
}

export function disposeInstrumentModel(root: THREE.Object3D) {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        m.dispose();
      }
    }
  });
}
