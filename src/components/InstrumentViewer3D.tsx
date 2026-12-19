import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  Play,
  Pause,
  Search,
  ChevronDown,
  ChevronUp,
  Sparkles,
  Layers,
  RotateCcw,
  Volume2,
  Music,
  Sliders,
} from 'lucide-react';
import { Channel } from '../types';
import {
  ALL_3D_INSTRUMENTS,
  GM_DRUM_PIECE_NAMES,
  GM_FAMILIES,
  GmFamilyName,
  GmInstrumentSpec,
  formatMidiNoteName,
  getGmInstrumentById,
  getGmInstrumentByProgram,
  resolveChannelToGmInstrument,
} from '../utils/gmInstrumentsCatalog';
import {
  InstrumentRigHandles,
  buildInstrument3DModel,
  disposeInstrumentModel,
} from '../engines/instrument3dFactory';
import {
  FurnaceBridge,
  ImpulseTrackerBridge,
  SunVoxBridge,
  TinyRsidBridge,
  getMidiPlaybackProgress,
  parseNoteNameToMidi,
  playNote,
  unlockAudioContextSync,
} from './AudioEngine';
import { tryGetGmProgramForPreset } from '../utils/soundFontEngine';
import { WorkletSynthBridge } from '../engines/workletSynthBridge';
import {
  PianoFallNote,
  PianoTimelineData,
  extractPianoTimelineFromBasicMidi,
  extractPianoTimelineFromPatterns,
  findVisiblePianoNotes,
  getNoteBendAtTime,
} from '../utils/pianoRollExtractor';
import { extractItPianoTimeline } from '../engines/impulseTrackerParser';
import { extractSidPianoTimelineAsync } from '../engines/tinyRsidBridge';

export interface InstrumentViewer3DProps {
  isPlaying: boolean;
  setIsPlaying: React.Dispatch<React.SetStateAction<boolean>>;
  bpm: number;
  baseSongBpm: number;
  songPatterns: any[][];
  currentPatternIndex: number;
  activeRow: number;
  channels: Channel[];
  channelPitches: { [key: number]: string };
  trackTitle: string;
  loadedMidiBuffer: ArrayBuffer | null;
  loadedMidiFileName: string;
  loadedFurBuffer: ArrayBuffer | null;
  loadedFtmDiverted?: boolean;
  loadedItBuffer?: ArrayBuffer | null;
  loadedSidBuffer?: ArrayBuffer | null;
  loadedSidFileName?: string;
  loadedSunVoxBuffer?: ArrayBuffer | null;
  liveElapsedSec: number;
  seekRatio: number;
}

type StageMode = 'solo' | 'band';
type CameraPreset = 'studio' | 'front' | 'top' | 'closeup';

interface PitchActivity {
  midi: number;
  bendSemitones: number;
  velocity: number; // 0..1
  attackPulse: number; // 0..1 decaying envelope
  lastTriggerMs: number;
}

const KEYBOARD_DEMO_NOTES = Array.from({ length: 88 }, (_, idx) => 21 + idx);

const DRUM_DEMO_NOTES: { midi: number; label: string }[] = [
  { midi: 36, label: 'Kick' },
  { midi: 38, label: 'Snare' },
  { midi: 42, label: 'Closed HH' },
  { midi: 46, label: 'Open HH' },
  { midi: 45, label: 'Low Tom' },
  { midi: 48, label: 'Mid Tom' },
  { midi: 50, label: 'Hi Tom' },
  { midi: 49, label: 'Crash' },
  { midi: 51, label: 'Ride' },
  { midi: 56, label: 'Cowbell' },
];

const BLACK_PCS = new Set([1, 3, 6, 8, 10]);

// Module-level scratch vectors to keep render loop allocation-free
const _tmpVecA = new THREE.Vector3();
const _tmpVecB = new THREE.Vector3();

function detectSoftwareWebGL(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      const renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
      if (/SwiftShader|llvmpipe|Software|Mesa|Microsoft Basic/i.test(renderer)) {
        return true;
      }
    }
    const base = String(gl.getParameter(gl.RENDERER) || '');
    return /SwiftShader|llvmpipe|Software|Mesa/i.test(base);
  } catch {
    return false;
  }
}

function getValveCombo(midi: number): [boolean, boolean, boolean] {
  const pc = ((midi % 12) + 12) % 12;
  switch (pc) {
    case 0: return [false, false, false];
    case 1: return [true, true, true];
    case 2: return [true, false, true];
    case 3: return [false, true, true];
    case 4: return [true, true, false];
    case 5: return [true, false, false];
    case 6: return [false, true, false];
    case 7: return [false, false, false];
    case 8: return [false, true, true];
    case 9: return [true, true, false];
    case 10: return [true, false, false];
    case 11: return [false, true, false];
    default: return [false, false, false];
  }
}

function animateInstrumentRig(
  rig: InstrumentRigHandles,
  activity: PitchActivity,
  nowSec: number,
  dt: number,
  exploded: boolean,
  stageSlotOffsetX: number,
  stageSlotOffsetZ: number,
  slotCount: number
) {
  const { spec, bodyGroup } = rig;
  const span = Math.max(12, spec.maxMidi - spec.minMidi);
  const effectiveMidi = activity.midi + activity.bendSemitones;
  const pNorm = Math.max(0, Math.min(1, (effectiveMidi - spec.minMidi) / span));
  const vel = activity.velocity;
  const pulse = activity.attackPulse;
  const active = vel > 0.02 || pulse > 0.02;

  // Pitch-driven spatial positioning on stage:
  // Every instrument shifts horizontally and lifts smoothly in height with pitch (higher notes = higher elevation).
  const pitchOffsetX = slotCount > 1 ? (pNorm - 0.5) * 0.36 : (pNorm - 0.5) * 1.85;
  const pitchDepthZ = (pNorm - 0.5) * 0.34 + pulse * 0.14;
  const maxLift = slotCount > 1 ? 0.54 : 0.88;
  const pitchHeightY = rig.isFloorGrounded
    ? Math.max(0, pNorm * maxLift + (active ? pulse * 0.045 : 0))
    : Math.max(0, 0.16 + pNorm * maxLift + pulse * 0.12 + Math.sin(nowSec * 1.6 + spec.variantSeed) * 0.025);

  const targetX = stageSlotOffsetX + pitchOffsetX;
  const targetY = pitchHeightY;
  const targetZ = stageSlotOffsetZ + pitchDepthZ;

  rig.root.position.x += (targetX - rig.root.position.x) * 0.16;
  rig.root.position.y += (targetY - rig.root.position.y) * 0.18;
  rig.root.position.z += (targetZ - rig.root.position.z) * 0.16;

  // Subtle natural posture sway (keep instruments planted and upright rather than leaning awkwardly)
  const rotScale = rig.isFloorGrounded ? 0.05 : 0.4;
  const targetRotZ = ((0.5 - pNorm) * 0.06 + Math.sin(nowSec * 6) * pulse * 0.015) * rotScale;
  const targetRotX = ((pNorm - 0.5) * 0.04 + pulse * 0.025) * rotScale;
  const targetRotY = (pNorm - 0.5) * (slotCount > 1 ? 0.1 : 0.16) + (activity.bendSemitones * 0.03);
  bodyGroup.rotation.z += (targetRotZ - bodyGroup.rotation.z) * 0.14;
  bodyGroup.rotation.x += (targetRotX - bodyGroup.rotation.x) * 0.14;
  bodyGroup.rotation.y += (targetRotY - bodyGroup.rotation.y) * 0.12;

  // Exploded view spreads internal parts cleanly outward from center
  if (exploded) {
    bodyGroup.traverse((obj) => {
      if (obj === bodyGroup) return;
      const base = obj.userData.basePos as THREE.Vector3 | undefined;
      if (!base || obj.parent !== bodyGroup) return;
      _tmpVecA.copy(base);
      if (_tmpVecA.lengthSq() < 0.001) _tmpVecA.set(0, 0.35, 0);
      _tmpVecA.normalize().multiplyScalar(0.55);
      _tmpVecB.copy(base).add(_tmpVecA);
      obj.position.lerp(_tmpVecB, 0.12);
    });
  } else {
    bodyGroup.traverse((obj) => {
      if (obj === bodyGroup) return;
      const base = obj.userData.basePos as THREE.Vector3 | undefined;
      if (!base || obj.parent !== bodyGroup) return;
      obj.position.lerp(base, 0.18);
    });
  }

  // 1. Keyboard keys & piano/celesta hammers
  if (rig.keys.length > 0) {
    const activeKeyIdx = Math.round(pNorm * (rig.keys.length - 1));
    for (let i = 0; i < rig.keys.length; i++) {
      const key = rig.keys[i];
      const baseRot = key.userData.baseRot as THREE.Euler | undefined;
      const isHit = active && i === activeKeyIdx;
      const targetAngle = (baseRot ? baseRot.x : 0) + (isHit ? 0.16 : 0);
      key.rotation.x += (targetAngle - key.rotation.x) * 0.35;
    }
  }
  if (rig.hammers.length > 0) {
    const activeHammerIdx = Math.round(pNorm * (rig.hammers.length - 1));
    for (let i = 0; i < rig.hammers.length; i++) {
      const hm = rig.hammers[i];
      const basePos = hm.userData.basePos as THREE.Vector3 | undefined;
      if (basePos && !exploded) {
        const lift = active && i === activeHammerIdx ? 0.085 + pulse * 0.05 : 0;
        hm.position.y += (basePos.y + lift - hm.position.y) * 0.35;
      }
    }
  }

  // 2. Mallet bars & articulated mallets
  if (rig.malletBars.length > 0) {
    const barIdx = Math.round(pNorm * (rig.malletBars.length - 1));
    for (let i = 0; i < rig.malletBars.length; i++) {
      const bar = rig.malletBars[i];
      const basePos = bar.userData.basePos as THREE.Vector3 | undefined;
      const isHit = active && i === barIdx;
      if (basePos && !exploded) {
        const dip = isHit ? -0.04 * pulse + Math.sin(nowSec * 36) * 0.012 * vel : 0;
        bar.position.y += (basePos.y + dip - bar.position.y) * 0.35;
      }
    }
    if (rig.mallets.length > 0) {
      const targetBar = rig.malletBars[barIdx];
      const targetX = targetBar?.position.x ?? 0;
      for (let m = 0; m < rig.mallets.length; m++) {
        const mal = rig.mallets[m];
        const basePos = mal.userData.basePos as THREE.Vector3 | undefined;
        const sideOffset = m === 0 ? -0.08 : 0.08;
        mal.position.x += (targetX + sideOffset - mal.position.x) * 0.25;
        if (basePos) {
          const strikeRot = active && m === barIdx % rig.mallets.length ? 0.38 * pulse : -0.1;
          mal.rotation.x += (strikeRot - mal.rotation.x) * 0.32;
        }
      }
    }
  }

  // 3. Fret neck position marker (Guitars, Basses, Strings, Keytar ribbon neck, Ethnic fretted)
  if (rig.fretMarker) {
    const basePos = rig.fretMarker.userData.basePos as THREE.Vector3 | undefined;
    if (basePos && !exploded) {
      if (rig.fretAxis === 'x') {
        const neckPosX = basePos.x + (pNorm - 0.5) * 0.52;
        rig.fretMarker.position.x += (neckPosX - rig.fretMarker.position.x) * 0.25;
      } else {
        const neckPosY = basePos.y + (pNorm - 0.35) * 0.56;
        rig.fretMarker.position.y += (neckPosY - rig.fretMarker.position.y) * 0.25;
      }
    }
  }

  // 4. Bow sweep (Violin, Viola, Cello, Ensemble, Fiddle)
  if (rig.bowGroup) {
    const basePos = rig.bowGroup.userData.basePos as THREE.Vector3 | undefined;
    if (basePos) {
      const sweep = active ? Math.sin(nowSec * (4.5 + pNorm * 4)) * 0.28 : 0;
      rig.bowGroup.position.x += (basePos.x + sweep - rig.bowGroup.position.x) * 0.22;
      rig.bowGroup.rotation.z = (pNorm - 0.5) * 0.28;
    }
  }

  // 5. Strings vibration + dots & glowing lines strictly along each string
  if (rig.strings.length > 0) {
    const activeStr = Math.min(rig.strings.length - 1, Math.floor(pNorm * rig.strings.length));
    for (let i = 0; i < rig.strings.length; i++) {
      const str = rig.strings[i];
      const baseScale = str.userData.baseScale as THREE.Vector3 | undefined;
      if (baseScale) {
        const vib = active && i === activeStr ? 1 + Math.abs(Math.sin(nowSec * 52)) * 1.35 * vel : 1;
        str.scale.x += (baseScale.x * vib - str.scale.x) * 0.32;
      }
    }
    if (rig.stringIndicators.length > 0) {
      const activeIndIdx = Math.min(rig.stringIndicators.length - 1, Math.floor(pNorm * rig.stringIndicators.length));
      for (let i = 0; i < rig.stringIndicators.length; i++) {
        const ind = rig.stringIndicators[i];
        const isHit = active && i === activeIndIdx;
        const targetDotY = (pNorm - 0.5) * 2 * ind.halfLen;
        ind.dot.position.y += (targetDotY - ind.dot.position.y) * 0.28;

        const targetLineOpacity = isHit ? 0.92 : active ? 0.32 : 0.22;
        ind.lineMat.opacity += (targetLineOpacity - ind.lineMat.opacity) * 0.25;

        const targetDotEmissive = isHit ? 2.5 + pulse * 1.4 : active ? 1.1 : 0.8;
        ind.dotMat.emissiveIntensity += (targetDotEmissive - ind.dotMat.emissiveIntensity) * 0.25;

        const dotFactor = isHit ? 1.35 + pulse * 0.45 : 0.78;
        const sWorld = ind.baseDotScale * dotFactor;
        const sx = Math.max(0.05, ind.stringMesh.scale.x);
        const sy = Math.max(0.05, ind.stringMesh.scale.y);
        const sz = Math.max(0.05, ind.stringMesh.scale.z);
        ind.dot.scale.set(sWorld / sx, sWorld / sy, sWorld / sz);
      }
    }
  }

  // 6. Brass piston valves & trombone slide extension
  if (rig.valves.length > 0) {
    const combo = getValveCombo(Math.round(activity.midi));
    for (let v = 0; v < rig.valves.length; v++) {
      const valve = rig.valves[v];
      const basePos = valve.userData.basePos as THREE.Vector3 | undefined;
      if (basePos) {
        const pressed = active && combo[v % 3] ? -0.045 : 0;
        valve.position.y += (basePos.y + pressed - valve.position.y) * 0.35;
      }
    }
  }
  if (rig.slideGroup) {
    const slidePosition = ((1 - pNorm) * 0.52);
    rig.slideGroup.position.z += (slidePosition - rig.slideGroup.position.z) * 0.25;
  }

  // 7. Woodwind / Pipe tone holes & pipes
  if (rig.toneHoles.length > 0) {
    const cutoff = Math.round(pNorm * rig.toneHoles.length);
    for (let i = 0; i < rig.toneHoles.length; i++) {
      const hole = rig.toneHoles[i];
      const basePos = hole.userData.basePos as THREE.Vector3 | undefined;
      const baseScale = hole.userData.baseScale as THREE.Vector3 | undefined;
      if (basePos && !exploded) {
        const isClosed = active && i >= cutoff;
        if (rig.toneHoleAnim === 'scale') {
          if (baseScale) {
            const s = isClosed ? 1 + 0.14 * pulse : 1;
            hole.scale.y += (baseScale.y * s - hole.scale.y) * 0.28;
          }
        } else if (rig.toneHoleAnim === 'y') {
          const press = isClosed ? -0.016 : 0;
          hole.position.y += (basePos.y + press - hole.position.y) * 0.28;
        } else {
          const press = isClosed ? -0.014 : 0;
          hole.position.z += (basePos.z + press - hole.position.z) * 0.28;
        }
      }
    }
  }
  if (rig.breathStreams.length > 0) {
    const canEmit = active && !exploded;
    for (let s = 0; s < rig.breathStreams.length; s++) {
      const stream = rig.breathStreams[s];
      if (exploded) {
        stream.points.visible = false;
        continue;
      }
      const {
        points,
        positions,
        colors,
        ages,
        lifetimes,
        speeds,
        driftU,
        driftV,
        holeIndices,
        spawnOrigins,
        exitDir,
        holeCount,
        mode,
        count,
        baseTint,
        spreadScale,
        speedScale,
      } = stream;
      const dx = exitDir[0];
      const dy = exitDir[1];
      const dz = exitDir[2];
      const isVerticalExit = Math.abs(dy) > 0.5;
      const cutoff = Math.round(pNorm * holeCount);
      const maxSpawnsThisFrame = Math.max(1, Math.ceil(count * dt * (1.8 + vel * 1.4)));
      let spawned = 0;
      let anyAlive = false;

      for (let i = 0; i < count; i++) {
        let age = ages[i] + dt;
        const life = lifetimes[i];

        if (age >= life) {
          if (canEmit && spawned < maxSpawnsThisFrame) {
            // Pick an acoustically active/open hole to emit airflow from
            let hIdx = 0;
            if (mode === 'single-mouth') {
              hIdx = 0;
            } else if (mode === 'pan-flute') {
              const targetPipe = Math.round(pNorm * (holeCount - 1));
              const jitter = spawned % 5 === 0 ? (Math.random() < 0.5 ? -1 : 1) : 0;
              hIdx = Math.max(0, Math.min(holeCount - 1, targetPipe + jitter));
            } else {
              hIdx = cutoff > 0 ? Math.floor(Math.random() * cutoff) : holeCount - 1;
            }
            holeIndices[i] = hIdx;
            const newLife = 0.48 + Math.random() * 0.42;
            lifetimes[i] = newLife;
            ages[i] = 0;
            age = 0;
            speeds[i] = 0.28 + Math.random() * 0.28;
            driftU[i] = (Math.random() - 0.5) * 0.16 * spreadScale;
            driftV[i] = (Math.random() - 0.5) * 0.16 * spreadScale;
            spawned++;
          } else {
            ages[i] = life;
            colors[i * 3] = 0;
            colors[i * 3 + 1] = 0;
            colors[i * 3 + 2] = 0;
            continue;
          }
        } else {
          ages[i] = age;
        }

        anyAlive = true;
        const u = Math.min(1, age / lifetimes[i]);
        const hIdx = holeIndices[i];
        const ox = spawnOrigins[hIdx * 3];
        const oy = spawnOrigins[hIdx * 3 + 1];
        const oz = spawnOrigins[hIdx * 3 + 2];

        const speedBoost = 0.72 + vel * 0.56 + pulse * 0.3;
        const dist = age * speeds[i] * speedScale * speedBoost;
        const sway = Math.sin(nowSec * 4.2 + i * 0.87) * age * 0.032 * spreadScale;
        const spreadT = age * (0.65 + u * 0.75);

        if (isVerticalExit) {
          positions[i * 3] = ox + dx * dist + driftU[i] * spreadT + sway;
          positions[i * 3 + 1] = oy + dy * dist;
          positions[i * 3 + 2] = oz + dz * dist + driftV[i] * spreadT + sway * 0.6;
        } else {
          positions[i * 3] = ox + dx * dist + driftU[i] * spreadT + sway;
          positions[i * 3 + 1] = oy + dy * dist + driftV[i] * spreadT + age * 0.085;
          positions[i * 3 + 2] = oz + dz * dist;
        }

        const fadeIn = u < 0.16 ? u / 0.16 : 1;
        const fadeOut = Math.pow(1 - u, 1.35);
        const lowNoteDim = mode === 'open-holes' && cutoff === 0 ? 0.52 : 1.0;
        const intensity = fadeIn * fadeOut * (0.4 + vel * 0.55 + pulse * 0.25) * lowNoteDim;

        colors[i * 3] = baseTint[0] * intensity;
        colors[i * 3 + 1] = baseTint[1] * intensity;
        colors[i * 3 + 2] = baseTint[2] * intensity;
      }

      points.visible = anyAlive;
      if (anyAlive) {
        const posAttr = points.geometry.getAttribute('position') as THREE.BufferAttribute;
        const colAttr = points.geometry.getAttribute('color') as THREE.BufferAttribute;
        posAttr.needsUpdate = true;
        colAttr.needsUpdate = true;
      }
    }
  }
  if (rig.glovedHands.length > 0 && rig.toneHoles.length > 0 && !exploded) {
    const holeCount = rig.toneHoles.length;
    // Higher pitch opens lower tone holes and moves active hand upward toward index 0 (or right toward shortest pipe on pan-flute)
    const activeHoleFloat =
      spec.archetype === 'pan-flute'
        ? pNorm * (holeCount - 1)
        : (1 - pNorm) * (holeCount - 1);

    for (let h = 0; h < rig.glovedHands.length; h++) {
      const hand = rig.glovedHands[h];
      const basePos = hand.group.userData.basePos as THREE.Vector3 | undefined;
      if (!basePos) continue;

      const isZoneActive =
        active &&
        activeHoleFloat >= hand.minHoleIdx - 0.5 &&
        activeHoleFloat <= hand.maxHoleIdx + 0.5;

      let targetCoord = hand.axis === 'x' ? basePos.x : basePos.y;
      if (hand.maxShift !== undefined) {
        const shiftNorm = pNorm - 0.5;
        targetCoord = (hand.axis === 'x' ? basePos.x : basePos.y) + shiftNorm * hand.maxShift * 2;
      } else {
        const clampedIdx = Math.max(hand.minHoleIdx, Math.min(hand.maxHoleIdx, activeHoleFloat));
        const idxLow = Math.floor(clampedIdx);
        const idxHigh = Math.min(holeCount - 1, Math.ceil(clampedIdx));
        const frac = clampedIdx - idxLow;
        const posA = rig.toneHoles[idxLow]?.userData.basePos as THREE.Vector3 | undefined;
        const posB = rig.toneHoles[idxHigh]?.userData.basePos as THREE.Vector3 | undefined;
        if (posA && posB) {
          const valA = hand.axis === 'x' ? posA.x : posA.y;
          const valB = hand.axis === 'x' ? posB.x : posB.y;
          targetCoord = valA + (valB - valA) * frac + hand.axisOffset;
        }
      }

      const pressOffset = isZoneActive ? hand.pressSign * (0.012 + pulse * 0.018) : 0;
      if (hand.axis === 'x') {
        hand.group.position.x += (targetCoord - hand.group.position.x) * 0.24;
      } else {
        hand.group.position.y += (targetCoord - hand.group.position.y) * 0.24;
      }
      if (hand.pressAxis === 'z') {
        hand.group.position.z += (basePos.z + pressOffset - hand.group.position.z) * 0.28;
      } else {
        hand.group.position.y += (basePos.y + pressOffset - hand.group.position.y) * 0.28;
      }
    }
  }
  if (rig.glovedFingers.length > 0) {
    const fingerCount = rig.glovedFingers.length;
    const fingerCutoff = Math.round(pNorm * fingerCount);
    const activeFingerIdx = Math.max(0, Math.min(fingerCount - 1, Math.floor((1 - pNorm) * fingerCount)));
    for (let i = 0; i < fingerCount; i++) {
      const finger = rig.glovedFingers[i];
      const baseRot = finger.userData.baseRot as THREE.Euler | undefined;
      if (baseRot) {
        const pressing = active && i >= fingerCutoff;
        const isPrimaryTap = active && i === activeFingerIdx;
        const pressAngle = isPrimaryTap
          ? -0.28 - pulse * 0.12
          : pressing
            ? -0.2 - pulse * 0.06
            : active
              ? 0.1
              : 0;
        finger.rotation.x += (baseRot.x + pressAngle - finger.rotation.x) * 0.3;
      }
    }
  }

  // 8. Accordion / Harmonica / Bagpipe bellows
  if (rig.bellows) {
    const breath = active ? 1 + Math.sin(nowSec * 5.2) * 0.14 * vel + pulse * 0.1 : 1;
    rig.bellows.scale.x += (breath - rig.bellows.scale.x) * 0.2;
  }

  // 9. Rotors & Oscillators (Organs/Helicopter/Music Box/Tape Reels)
  const spinSpeed = 0.012 + (active ? (0.04 + pNorm * 0.085) * (0.4 + vel) : 0);
  if (rig.rotors.length > 0) {
    for (let r = 0; r < rig.rotors.length; r++) {
      rig.rotors[r].rotation.y += spinSpeed * (r % 2 === 0 ? 1 : -1.2);
    }
  }
  if (rig.rotorsX.length > 0) {
    for (let r = 0; r < rig.rotorsX.length; r++) {
      rig.rotorsX[r].rotation.x += spinSpeed * (r % 2 === 0 ? 1 : -1.2);
    }
  }
  if (rig.rotorsZ.length > 0) {
    for (let r = 0; r < rig.rotorsZ.length; r++) {
      rig.rotorsZ[r].rotation.z += spinSpeed * (r % 2 === 0 ? -1 : 1.15);
    }
  }
  if (rig.oscillators.length > 0) {
    for (let o = 0; o < rig.oscillators.length; o++) {
      const osc = rig.oscillators[o];
      const basePos = osc.userData.basePos as THREE.Vector3 | undefined;
      if (basePos && !exploded) {
        const pitchLift = (pNorm - 0.5) * 0.25 + Math.sin(nowSec * (4 + pNorm * 8) + o) * (0.03 + 0.09 * vel);
        osc.position.y += (basePos.y + pitchLift - osc.position.y) * 0.22;
      }
      const scalePop = 1 + pulse * 0.25;
      osc.scale.setScalar(scalePop);
    }
  }

  // 10. Channel 10 Drum Kit & NES Noise Hybrid Drum articulation
  if (spec.isDrumKit || spec.archetype === 'chip-nes-drums') {
    const pieceMeta = GM_DRUM_PIECE_NAMES[Math.round(activity.midi)];
    let hitPiece: keyof typeof rig.drumPieces | null = null;
    if (active) {
      if (spec.archetype === 'chip-nes-drums') {
        hitPiece =
          pNorm < 0.22
            ? 'kick'
            : pNorm < 0.42
              ? 'tom-low'
              : pNorm < 0.6
                ? 'snare'
                : pNorm < 0.78
                  ? 'hihat'
                  : 'crash';
      } else {
        hitPiece = pieceMeta?.piece || 'perc';
      }
    }
    (Object.keys(rig.drumPieces) as Array<keyof typeof rig.drumPieces>).forEach((key) => {
      const list = rig.drumPieces[key];
      const isHit = hitPiece === key;
      for (const piece of list) {
        const baseScale = piece.userData.baseScale as THREE.Vector3 | undefined;
        const baseRot = piece.userData.baseRot as THREE.Euler | undefined;
        if (baseScale) {
          const bump = isHit ? 1 + pulse * 0.14 : 1;
          piece.scale.x += (baseScale.x * bump - piece.scale.x) * 0.35;
          piece.scale.z += (baseScale.z * bump - piece.scale.z) * 0.35;
        }
        if (baseRot && (key === 'crash' || key === 'ride' || key === 'hihat')) {
          const wobble = isHit ? Math.sin(nowSec * 36) * 0.16 * pulse : 0;
          piece.rotation.x += (baseRot.x + wobble - piece.rotation.x) * 0.35;
        }
      }
    });
  }

  // 11. Emissive accent glow response
  const targetGlow = active ? 0.65 + vel * 1.15 + pulse * 0.9 : 0.28;
  for (const am of rig.accentMeshes) {
    const mat = am.material as THREE.MeshStandardMaterial;
    if (mat && typeof mat.emissiveIntensity === 'number') {
      mat.emissiveIntensity += (targetGlow - mat.emissiveIntensity) * 0.24;
    }
  }
}

export default function InstrumentViewer3D({
  isPlaying,
  setIsPlaying,
  bpm,
  baseSongBpm,
  songPatterns,
  currentPatternIndex,
  activeRow,
  channels,
  channelPitches,
  trackTitle,
  loadedMidiBuffer,
  loadedMidiFileName,
  loadedFurBuffer,
  loadedFtmDiverted,
  loadedItBuffer = null,
  loadedSidBuffer = null,
  loadedSidFileName = 'tune.sid',
  loadedSunVoxBuffer = null,
  liveElapsedSec,
  seekRatio,
}: InstrumentViewer3DProps) {
  const [stageMode, setStageMode] = useState<StageMode>('band');
  const [selectedFamily, setSelectedFamily] = useState<GmFamilyName | 'All'>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedInstId, setSelectedInstId] = useState<string>('gm_1');
  const [manualPitch, setManualPitch] = useState<number>(60);
  const [autoArpeggio, setAutoArpeggio] = useState<boolean>(false);
  const [explodedView, setExplodedView] = useState<boolean>(false);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('studio');
  const [dockOpen, setDockOpen] = useState<boolean>(true);
  const [lastTriggeredLabel, setLastTriggeredLabel] = useState<string>('C4');

  const selectedSpec = useMemo(() => getGmInstrumentById(selectedInstId), [selectedInstId]);

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return ALL_3D_INSTRUMENTS.filter((item) => {
      if (selectedFamily !== 'All' && item.family !== selectedFamily) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.standardName.toLowerCase().includes(q) ||
        (item.alias && item.alias.toLowerCase().includes(q)) ||
        item.family.toLowerCase().includes(q) ||
        String(item.program1) === q
      );
    });
  }, [selectedFamily, searchQuery]);

  // Song timeline extraction (mirrors PianoView so Band & Solo modes follow live song notes!)
  const [sidRuntime, setSidRuntime] = useState(() => TinyRsidBridge.getState());
  useEffect(() => {
    return TinyRsidBridge.subscribe((next) => {
      setSidRuntime((prev) =>
        prev.hasSidLoaded === next.hasSidLoaded &&
        prev.currentSubtune === next.currentSubtune &&
        prev.durationSeconds === next.durationSeconds
          ? prev
          : next
      );
    });
  }, []);

  const [sidTimeline, setSidTimeline] = useState<PianoTimelineData | null>(null);
  useEffect(() => {
    if (!loadedSidBuffer) {
      setSidTimeline(null);
      return;
    }
    const ac = new AbortController();
    void extractSidPianoTimelineAsync(loadedSidBuffer, loadedSidFileName, {
      bpm,
      durationSec: sidRuntime.hasSidLoaded ? sidRuntime.durationSeconds : undefined,
      subtune1Based: sidRuntime.hasSidLoaded ? sidRuntime.currentSubtune : undefined,
      chipModelOverride: sidRuntime.chipModelOverride,
      clockOverride: sidRuntime.clockOverride,
      signal: ac.signal,
    })
      .then((tl) => {
        if (!ac.signal.aborted) setSidTimeline(tl);
      })
      .catch(() => {});
    return () => ac.abort();
  }, [loadedSidBuffer, loadedSidFileName, bpm, sidRuntime]);

  const timeline: PianoTimelineData = useMemo(() => {
    if (loadedSidBuffer && sidTimeline && sidTimeline.notes.length > 0) return sidTimeline;
    if (loadedSunVoxBuffer) {
      const svTl = SunVoxBridge.getExtractedPianoTimeline();
      if (svTl && svTl.notes.length > 0) return svTl;
    }
    if (loadedItBuffer) {
      const itTl = extractItPianoTimeline(loadedItBuffer);
      if (itTl.notes.length > 0) return itTl;
    }
    if (loadedMidiBuffer) {
      const midiTl = extractPianoTimelineFromBasicMidi(loadedMidiBuffer, loadedMidiFileName);
      if (midiTl.notes.length > 0) return midiTl;
    }
    return extractPianoTimelineFromPatterns(songPatterns, bpm, channels);
  }, [
    loadedSidBuffer,
    sidTimeline,
    loadedSunVoxBuffer,
    loadedItBuffer,
    loadedMidiBuffer,
    loadedMidiFileName,
    songPatterns,
    bpm,
    channels,
  ]);

  // Active channels shown in Band Stage mode (up to 12 active channels)
  const bandChannelSlots = useMemo(() => {
    const enabled = channels.filter((c) => c.enabled && !c.mute).slice(0, 12);
    const list = enabled.length > 0 ? enabled : channels.slice(0, 8);
    const midiChMap = new Map<number, { isDrum: boolean; gmProgram?: number }>();
    if (loadedMidiBuffer && timeline.sourceKind === 'midi') {
      for (const ac of timeline.activeChannels) {
        midiChMap.set(ac.channel, { isDrum: ac.isDrum, gmProgram: ac.gmProgram });
      }
    }
    return list.map((ch) => {
      const midiInfo = midiChMap.get(ch.id - 1);
      const knownPresetProg = tryGetGmProgramForPreset(ch.soundFontPreset);
      const spec =
        midiInfo && (!ch.soundFontPreset || knownPresetProg === null)
          ? getGmInstrumentByProgram(midiInfo.gmProgram ?? 0, midiInfo.isDrum)
          : resolveChannelToGmInstrument(ch.id - 1, ch.soundFontPreset, ch.chip, tryGetGmProgramForPreset, ch.label);
      return {
        channelId: ch.id,
        channelIndex0: ch.id - 1,
        spec,
      };
    });
  }, [channels, loadedMidiBuffer, timeline]);

  // Keep live state readable inside WebGL render loop without recreating WebGL scene
  const liveRef = useRef({
    stageMode,
    selectedSpec,
    bandChannelSlots,
    manualPitch,
    autoArpeggio,
    explodedView,
    isPlaying,
    bpm,
    baseSongBpm,
    currentPatternIndex,
    activeRow,
    rowsPerPattern: Math.max(1, songPatterns[0]?.length || 64),
    loadedMidiBuffer,
    loadedFurBuffer,
    loadedFtmDiverted,
    loadedItBuffer,
    loadedSidBuffer,
    loadedSunVoxBuffer,
    liveElapsedSec,
    seekRatio,
    timeline,
    channelPitches,
  });

  liveRef.current = {
    stageMode,
    selectedSpec,
    bandChannelSlots,
    manualPitch,
    autoArpeggio,
    explodedView,
    isPlaying,
    bpm,
    baseSongBpm,
    currentPatternIndex,
    activeRow,
    rowsPerPattern: Math.max(1, songPatterns[0]?.length || 64),
    loadedMidiBuffer,
    loadedFurBuffer,
    loadedFtmDiverted,
    loadedItBuffer,
    loadedSidBuffer,
    loadedSunVoxBuffer,
    liveElapsedSec,
    seekRatio,
    timeline,
    channelPitches,
  };

  // Manual trigger activity map per instrument/channel
  const manualActivityRef = useRef<PitchActivity>({
    midi: 60,
    bendSemitones: 0,
    velocity: 0,
    attackPulse: 0,
    lastTriggerMs: 0,
  });

  const triggerAuditionPitch = (midi: number, specOverride?: GmInstrumentSpec) => {
    const spec = specOverride || selectedSpec;
    const clampedMidi = Math.max(21, Math.min(108, Math.round(midi)));
    setManualPitch(clampedMidi);
    const drumPiece = spec.isDrumKit ? GM_DRUM_PIECE_NAMES[clampedMidi]?.label : undefined;
    setLastTriggeredLabel(drumPiece ? `${formatMidiNoteName(clampedMidi)} (${drumPiece})` : formatMidiNoteName(clampedMidi));

    manualActivityRef.current = {
      midi: clampedMidi,
      bendSemitones: 0,
      velocity: 0.92,
      attackPulse: 1.0,
      lastTriggerMs: performance.now(),
    };

    try {
      unlockAudioContextSync();
      const presetId = spec.isDrumKit ? `gm_drumkit_${spec.program0}` : `gm_prog_${spec.program0}`;
      const chId = spec.isDrumKit ? 10 : 1;
      playNote(chId, 'SF2/SFE', formatMidiNoteName(clampedMidi), 0.38, 86, 50, presetId);
    } catch {}
  };

  // When switching instrument, jump pitch slider to its natural default pitch & gently bounce it
  const handleSelectInstrument = (spec: GmInstrumentSpec, audition = false) => {
    setSelectedInstId(spec.id);
    setStageMode('solo');
    setManualPitch(spec.defaultMidi);
    if (audition) {
      triggerAuditionPitch(spec.defaultMidi, spec);
    } else {
      manualActivityRef.current = {
        midi: spec.defaultMidi,
        bendSemitones: 0,
        velocity: 0.55,
        attackPulse: 0.85,
        lastTriggerMs: performance.now(),
      };
      setLastTriggeredLabel(formatMidiNoteName(spec.defaultMidi));
    }
  };

  // Three.js scene refs
  const mountRef = useRef<HTMLDivElement | null>(null);
  const cameraApiRef = useRef<{
    applyPreset: (preset: CameraPreset) => void;
  } | null>(null);
  const rebuildModelsRef = useRef<(() => void) | null>(null);

  // Trigger model rebuild whenever selectedSpec, stageMode, or bandChannelSlots changes
  useEffect(() => {
    rebuildModelsRef.current?.();
  }, [selectedSpec, stageMode, bandChannelSlots]);

  useEffect(() => {
    cameraApiRef.current?.applyPreset(cameraPreset);
  }, [cameraPreset]);

  // Auto-arpeggio / scale walkthrough when enabled in Solo Mode
  useEffect(() => {
    if (!autoArpeggio) return;
    let step = 0;
    const id = window.setInterval(() => {
      const spec = liveRef.current.selectedSpec;
      if (spec.isDrumKit) {
        const hit = DRUM_DEMO_NOTES[step % DRUM_DEMO_NOTES.length];
        triggerAuditionPitch(hit.midi, spec);
      } else {
        const span = Math.max(12, spec.maxMidi - spec.minMidi);
        const frac = (step % 9) / 8;
        const note = Math.round(spec.minMidi + frac * Math.min(36, span));
        triggerAuditionPitch(note, spec);
      }
      step++;
    }, 340);
    return () => window.clearInterval(id);
  }, [autoArpeggio]);

  // Main Three.js setup & render loop
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    const gl = renderer.getContext();
    const isSoftwareGl = detectSoftwareWebGL(gl);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSoftwareGl ? 1 : 2));
    renderer.setSize(container.clientWidth || 800, container.clientHeight || 520, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x07090f);
    scene.fog = new THREE.FogExp2(0x07090f, 0.032);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmrem.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.65;

    const camera = new THREE.PerspectiveCamera(
      42,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.1,
      80
    );
    camera.position.set(2.4, 3.1, 6.5);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.95, 0);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.minDistance = 2.0;
    controls.maxDistance = 14.0;
    controls.maxPolarAngle = Math.PI * 0.49;

    // 3-point warm/cool studio lighting + hemisphere bounce
    const hemi = new THREE.HemisphereLight(0xcbd5e1, 0x0f172a, 0.65);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff4e0, 2.2);
    keyLight.position.set(4.2, 6.8, 4.5);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.bias = -0.0004;
      keyLight.shadow.camera.near = 1;
      keyLight.shadow.camera.far = 22;
      keyLight.shadow.camera.left = -5.5;
      keyLight.shadow.camera.right = 5.5;
      keyLight.shadow.camera.top = 5.5;
      keyLight.shadow.camera.bottom = -5.5;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.35);
    rimLight.position.set(-4.5, 3.2, -4.0);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xe2e8f0, 0.72);
    fillLight.position.set(-2.6, 1.8, 5.2);
    scene.add(fillLight);

    // Stage floor disc + circular pitch reference rings + stage ruler
    const stageGroup = new THREE.Group();
    scene.add(stageGroup);

    const stageMat = new THREE.MeshStandardMaterial({
      color: 0x0c111d,
      roughness: 0.72,
      metalness: 0.25,
    });
    const stageDisc = new THREE.Mesh(new THREE.CylinderGeometry(5.6, 5.8, 0.14, 48), stageMat);
    stageDisc.position.y = -0.07;
    stageDisc.receiveShadow = true;
    stageGroup.add(stageDisc);

    const ringMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.22 });
    const stageRing = new THREE.Mesh(new THREE.RingGeometry(2.85, 2.88, 64), ringMat);
    stageRing.rotation.x = -Math.PI / 2;
    stageRing.position.y = 0.003;
    stageGroup.add(stageRing);

    const pitchTrackMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.35 });
    const pitchTrackBar = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.006, 0.025), pitchTrackMat);
    pitchTrackBar.position.set(0, 0.004, 1.15);
    stageGroup.add(pitchTrackBar);

    const modelsContainer = new THREE.Group();
    scene.add(modelsContainer);

    let activeRigs: { rig: InstrumentRigHandles; channelIndex0: number; slotX: number; slotZ: number }[] = [];

    const clearRigs = () => {
      for (const item of activeRigs) {
        modelsContainer.remove(item.rig.root);
        disposeInstrumentModel(item.rig.root);
      }
      activeRigs = [];
    };

    const rebuildModels = () => {
      clearRigs();
      const st = liveRef.current;
      if (st.stageMode === 'solo') {
        const rig = buildInstrument3DModel(st.selectedSpec);
        modelsContainer.add(rig.root);
        activeRigs.push({ rig, channelIndex0: 0, slotX: 0, slotZ: 0 });
      } else {
        const slots = st.bandChannelSlots;
        const n = slots.length;
        const twoRows = n > 7;
        const frontCount = twoRows ? Math.ceil(n / 2) : n;
        const backCount = n - frontCount;
        slots.forEach((slot, idx) => {
          const rig = buildInstrument3DModel(slot.spec);
          rig.root.scale.multiplyScalar(n > 8 ? 0.58 : 0.68);
          const isBackRow = twoRows && idx >= frontCount;
          const rowCount = isBackRow ? backCount : frontCount;
          const rowIdx = isBackRow ? idx - frontCount : idx;
          const radius = isBackRow ? 3.85 : n <= 3 ? 2.15 : 2.95;
          const angle = rowCount === 1 ? 0 : ((rowIdx / (rowCount - 1)) - 0.5) * Math.PI * (isBackRow ? 0.78 : 0.88);
          const x = Math.sin(angle) * radius;
          const z = -Math.cos(angle) * radius * 0.55 + (isBackRow ? -0.35 : 0.45);
          rig.root.position.set(x, 0, z);
          rig.root.rotation.y = -angle * 0.55;
          modelsContainer.add(rig.root);
          activeRigs.push({ rig, channelIndex0: slot.channelIndex0, slotX: x, slotZ: z });
        });
      }
    };
    rebuildModelsRef.current = rebuildModels;
    rebuildModels();

    const applyPreset = (preset: CameraPreset) => {
      const isBand = liveRef.current.stageMode === 'band';
      if (preset === 'front') {
        camera.position.set(0, isBand ? 2.1 : 1.5, isBand ? 6.8 : 4.2);
        controls.target.set(0, 0.95, 0);
      } else if (preset === 'top') {
        camera.position.set(0, isBand ? 7.2 : 4.8, 0.6);
        controls.target.set(0, 0.6, 0);
      } else if (preset === 'closeup') {
        camera.position.set(1.15, 1.45, 2.35);
        controls.target.set(0, 0.92, 0);
      } else {
        camera.position.set(isBand ? 2.4 : 1.85, isBand ? 3.1 : 2.25, isBand ? 6.5 : 4.4);
        controls.target.set(0, 0.95, 0);
      }
      controls.update();
    };
    cameraApiRef.current = { applyPreset };

    // Click directly on 3D instrument to play pitch mapped to click Y height + X offset
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let pointerDownPos = { x: 0, y: 0 };

    const onPointerDown = (ev: PointerEvent) => {
      pointerDownPos = { x: ev.clientX, y: ev.clientY };
    };
    const onPointerUp = (ev: PointerEvent) => {
      const dist = Math.hypot(ev.clientX - pointerDownPos.x, ev.clientY - pointerDownPos.y);
      if (dist > 6) return; // ignore orbit drags
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(modelsContainer.children, true);
      if (hits.length > 0) {
        const hit = hits[0];
        let matchedRig = activeRigs[0];
        for (const item of activeRigs) {
          let cur: THREE.Object3D | null = hit.object;
          while (cur) {
            if (cur === item.rig.root) {
              matchedRig = item;
              break;
            }
            cur = cur.parent;
          }
        }
        const spec = matchedRig.rig.spec;
        const clickFrac = Math.max(0, Math.min(1, (hit.point.y / 2.0 + (pointerNdc.x + 1) * 0.25) * 0.8));
        const midi = Math.round(spec.minMidi + clickFrac * (spec.maxMidi - spec.minMidi));
        triggerAuditionPitch(midi, spec);
      }
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    // ResizeObserver
    const updateSize = () => {
      const w = Math.max(320, container.clientWidth);
      const h = Math.max(240, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    const ro = new ResizeObserver(updateSize);
    ro.observe(container);

    // Zero-GC animation loop with software WebGL frame pacing
    let rafId = 0;
    let disposed = false;
    let frameTimerId = 0;
    let lastFrameSec = 0;
    const channelStates = new Map<number, PitchActivity>();
    const activeNotesPerCh = new Map<number, PianoFallNote[]>();

    const getPlaybackTimeSec = (): number => {
      const st = liveRef.current;
      const tl = st.timeline;
      const rate = Math.max(0.25, Math.min(4.0, st.bpm / (st.baseSongBpm || 125)));
      if (tl.sourceKind === 'sid' && st.loadedSidBuffer && TinyRsidBridge.getState().hasSidLoaded) {
        return TinyRsidBridge.getProgress().elapsedSeconds;
      }
      if (tl.sourceKind === 'sunvox' && st.loadedSunVoxBuffer) {
        return SunVoxBridge.getProgress().elapsedSeconds;
      }
      if (tl.sourceKind === 'midi' && st.loadedMidiBuffer) {
        if (st.isPlaying && WorkletSynthBridge.isSequencerPlaying()) {
          return WorkletSynthBridge.getSequencerProgress(rate).currentTime;
        }
        if (st.isPlaying) {
          return getMidiPlaybackProgress(st.bpm, st.baseSongBpm).ratio * tl.durationSeconds;
        }
        return st.seekRatio > 0 ? st.seekRatio * tl.durationSeconds : st.liveElapsedSec * rate;
      }
      if (st.loadedItBuffer) {
        const itProg = ImpulseTrackerBridge.getPlaybackProgress();
        if (itProg.totalSeconds > 0) return itProg.ratio * tl.durationSeconds;
      }
      if (st.loadedFurBuffer || st.loadedFtmDiverted) {
        const furProg = FurnaceBridge.getPlaybackProgress();
        if (furProg.totalSeconds > 0) return furProg.ratio * tl.durationSeconds;
      }
      const secPerRow = 60 / Math.max(30, st.bpm) / 4;
      const ordSec =
        tl.orderStartSec && st.currentPatternIndex < tl.orderStartSec.length
          ? tl.orderStartSec[st.currentPatternIndex]
          : st.currentPatternIndex * st.rowsPerPattern * secPerRow;
      return ordSec + st.activeRow * secPerRow;
    };

    const tick = (nowMs: number) => {
      if (disposed) return;
      const nowSec = nowMs * 0.001;
      const dt = lastFrameSec > 0 ? Math.min(0.05, Math.max(0.004, nowSec - lastFrameSec)) : 0.016;
      lastFrameSec = nowSec;
      const st = liveRef.current;

      // Decay manual trigger pulse
      const man = manualActivityRef.current;
      const elapsedManSec = Math.max(0, (nowMs - man.lastTriggerMs) / 1000);
      man.attackPulse = Math.max(0, 1 - elapsedManSec / 0.35);
      man.velocity = elapsedManSec < 0.55 ? 0.85 * (1 - elapsedManSec / 0.55) : 0;

      // Query active song notes when playing
      activeNotesPerCh.clear();
      if (st.isPlaying && st.timeline.notes.length > 0) {
        const t = getPlaybackTimeSec();
        const visible = findVisiblePianoNotes(st.timeline, t - 0.04, t + 0.04);
        for (let i = 0; i < visible.length; i++) {
          const n = visible[i];
          if (n.startSec <= t && n.endSec >= t) {
            const list = activeNotesPerCh.get(n.channel);
            if (list) list.push(n);
            else activeNotesPerCh.set(n.channel, [n]);
          }
        }
      }

      for (let i = 0; i < activeRigs.length; i++) {
        const { rig, channelIndex0, slotX, slotZ } = activeRigs[i];
        let act = channelStates.get(i);
        if (!act) {
          act = {
            midi: rig.spec.defaultMidi,
            bendSemitones: 0,
            velocity: 0,
            attackPulse: 0,
            lastTriggerMs: 0,
          };
          channelStates.set(i, act);
        }

        const chNotes = activeNotesPerCh.get(channelIndex0);
        const livePitchStr = st.channelPitches[channelIndex0 + 1];
        const livePitchMidi = livePitchStr ? parseNoteNameToMidi(livePitchStr) : null;
        if (st.isPlaying && chNotes && chNotes.length > 0) {
          const topNote = chNotes[chNotes.length - 1];
          const songTime = getPlaybackTimeSec();
          const bend = getNoteBendAtTime(topNote, songTime);
          if (act.midi !== topNote.midiNote) {
            act.attackPulse = 1.0;
            act.lastTriggerMs = nowMs;
          } else {
            act.attackPulse = Math.max(0, act.attackPulse - 0.08);
          }
          act.midi = topNote.midiNote;
          act.bendSemitones = bend;
          act.velocity = Math.max(0.25, topNote.velocity / 127);
        } else if (st.isPlaying && livePitchMidi !== null) {
          if (act.midi !== livePitchMidi) {
            act.attackPulse = 1.0;
            act.lastTriggerMs = nowMs;
          } else {
            act.attackPulse = Math.max(0, act.attackPulse - 0.08);
          }
          act.midi = livePitchMidi;
          act.bendSemitones = 0;
          act.velocity = 0.72;
        } else if (st.stageMode === 'solo') {
          // Use manual pitch slider + live audition pulse when not overridden by active playback notes
          act.midi = man.midi !== 60 || elapsedManSec < 1.2 ? man.midi : st.manualPitch;
          act.bendSemitones = 0;
          act.velocity = man.velocity;
          act.attackPulse = man.attackPulse;
        } else {
          act.velocity *= 0.88;
          act.attackPulse *= 0.85;
        }

        animateInstrumentRig(
          rig,
          act,
          nowSec,
          dt,
          st.explodedView,
          slotX,
          slotZ,
          activeRigs.length
        );
      }

      controls.update();
      renderer.render(scene, camera);
      afterDraw();
    };

    const afterDraw = () => {
      if (disposed) return;
      if (isSoftwareGl) {
        frameTimerId = window.setTimeout(() => {
          if (!disposed) rafId = requestAnimationFrame(tick);
        }, 42);
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      clearTimeout(frameTimerId);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      clearRigs();
      stageMat.dispose();
      ringMat.dispose();
      pitchTrackMat.dispose();
      stageDisc.geometry.dispose();
      stageRing.geometry.dispose();
      pitchTrackBar.geometry.dispose();
      envRT.dispose();
      pmrem.dispose();
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div className="flex flex-col h-full min-h-[580px] bg-zinc-950 border border-zinc-800/80 rounded-xl overflow-hidden relative select-none">
      {/* FULL-BLEED 3D VIEWPORT */}
      <div className="relative flex-1 min-h-[340px] w-full overflow-hidden">
        <div ref={mountRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

        {/* TOP BAR (NO BACKDROP-BLUR OVER WEBGL) */}
        <div className="absolute top-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
          {/* Left: Current Instrument & Pitch Badge */}
          <div className="pointer-events-auto flex items-center gap-2 bg-zinc-950/95 border border-zinc-800 rounded-lg px-3 py-1.5 shadow-lg">
            <span className="text-[11px] font-mono font-bold text-cyan-400">
              {stageMode === 'band'
                ? `Band Stage (${bandChannelSlots.length} Ch)`
                : selectedSpec.chipBadge
                  ? `[${selectedSpec.chipBadge}] ${selectedSpec.name}`
                  : `.${selectedSpec.program1} ${selectedSpec.name}`}
            </span>
            <span className="text-[10px] text-zinc-400 border-l border-zinc-800 pl-2">
              {stageMode === 'band'
                ? (trackTitle || 'Live Sequence')
                : `${selectedSpec.family}${selectedSpec.alias ? ` · ${selectedSpec.alias}` : ''}`}
            </span>
            <span className="text-[10px] font-mono text-amber-300 border-l border-zinc-800 pl-2">
              Pitch: {lastTriggeredLabel}
            </span>
          </div>

          {/* Right: Stage Controls */}
          <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 bg-zinc-950/95 border border-zinc-800 rounded-lg p-1 shadow-lg">
            <button
              type="button"
              onClick={() => {
                unlockAudioContextSync();
                setIsPlaying((p) => !p);
              }}
              className={`h-7 px-2.5 rounded text-[11px] font-bold flex items-center gap-1 cursor-pointer transition ${
                isPlaying
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 hover:bg-cyan-500/25'
              }`}
            >
              {isPlaying ? <Pause size={12} /> : <Play size={12} />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>

            <button
              type="button"
              onClick={() => setStageMode((m) => (m === 'solo' ? 'band' : 'solo'))}
              className={`h-7 px-2.5 rounded text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition border ${
                stageMode === 'band'
                  ? 'bg-violet-500/20 text-violet-300 border-violet-500/40'
                  : 'bg-zinc-900 text-zinc-300 border-zinc-800 hover:border-zinc-700'
              }`}
              title="Switch between inspecting one GM instrument or all active song channels in 3D"
            >
              <Music size={12} />
              <span>{stageMode === 'band' ? 'Band Stage' : 'Solo Model'}</span>
            </button>

            <button
              type="button"
              onClick={() => setExplodedView((v) => !v)}
              className={`h-7 px-2.5 rounded text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition border ${
                explodedView
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                  : 'bg-zinc-900 text-zinc-300 border-zinc-800 hover:border-zinc-700'
              }`}
              title="Separate model components spatially"
            >
              <Layers size={12} />
              <span>Explode</span>
            </button>

            <div className="flex items-center border-l border-zinc-800 pl-1 gap-1">
              {(['studio', 'front', 'top', 'closeup'] as CameraPreset[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setCameraPreset(p);
                    cameraApiRef.current?.applyPreset(p);
                  }}
                  className={`h-7 px-2 rounded text-[10px] uppercase font-mono cursor-pointer transition ${
                    cameraPreset === p
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/35'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
                  }`}
                >
                  {p}
                </button>
              ))}
              <button
                type="button"
                onClick={() => cameraApiRef.current?.applyPreset(cameraPreset)}
                className="h-7 w-7 rounded flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 cursor-pointer"
                title="Reset Camera"
              >
                <RotateCcw size={12} />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* COLLAPSIBLE BOTTOM DOCK: PITCH AUDITION + 128 GM + 10 DRUM KITS BROWSER */}
      <div className="bg-zinc-950 border-t border-zinc-800/90 flex flex-col">
        {/* Dock Header / Pitch Control Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 border-b border-zinc-900">
          <div className="flex flex-wrap items-center gap-3">
            {/* Continuous Pitch Slider (Repositions 3D Model Live!) */}
            <div className="flex items-center gap-2">
              <Sliders size={13} className="text-cyan-400" />
              <span className="text-[11px] font-semibold text-zinc-300">Pitch Position</span>
              <input
                type="range"
                min={selectedSpec.minMidi}
                max={selectedSpec.maxMidi}
                value={Math.max(selectedSpec.minMidi, Math.min(selectedSpec.maxMidi, manualPitch))}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setManualPitch(val);
                  triggerAuditionPitch(val);
                }}
                className="w-32 sm:w-44 accent-cyan-400 cursor-pointer"
                aria-label="MIDI Pitch Position"
              />
              <span className="text-[11px] font-mono text-cyan-300 w-10">
                {formatMidiNoteName(manualPitch)}
              </span>
            </div>

            {/* Interactive Full 88-Key Audition Keyboard or Drum Pads */}
            <div className="hidden lg:flex items-center gap-0.5 bg-zinc-900/90 p-1 rounded border border-zinc-800 max-w-[52vw] overflow-x-auto">
              {selectedSpec.isDrumKit
                ? DRUM_DEMO_NOTES.map((d) => (
                    <button
                      key={d.midi}
                      type="button"
                      onClick={() => triggerAuditionPitch(d.midi)}
                      className={`px-2 py-1 rounded text-[10px] font-mono cursor-pointer transition shrink-0 ${
                        manualPitch === d.midi
                          ? 'bg-amber-500/25 text-amber-200 border border-amber-400/50'
                          : 'text-zinc-300 hover:bg-zinc-800'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))
                : KEYBOARD_DEMO_NOTES.map((midi) => {
                    const isBlack = BLACK_PCS.has(midi % 12);
                    const active = manualPitch === midi;
                    return (
                      <button
                        key={midi}
                        type="button"
                        onClick={() => triggerAuditionPitch(midi)}
                        className={`h-6 min-w-[26px] px-1 rounded-sm text-[8.5px] font-mono cursor-pointer transition shrink-0 ${
                          active
                            ? 'bg-cyan-500 text-zinc-950 font-bold'
                            : isBlack
                              ? 'bg-zinc-950 text-zinc-400 hover:bg-zinc-800 border border-zinc-800'
                              : 'bg-zinc-200 text-zinc-900 hover:bg-white'
                        }`}
                        title={`Play ${formatMidiNoteName(midi)}`}
                      >
                        {formatMidiNoteName(midi)}
                      </button>
                    );
                  })}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => triggerAuditionPitch(manualPitch)}
              className="h-7 px-2.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/35 hover:bg-cyan-500/25 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Volume2 size={12} />
              <span>Play Note</span>
            </button>

            <button
              type="button"
              onClick={() => setAutoArpeggio((a) => !a)}
              className={`h-7 px-2.5 rounded text-[11px] font-semibold flex items-center gap-1 cursor-pointer border transition ${
                autoArpeggio
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                  : 'bg-zinc-900 text-zinc-300 border-zinc-800 hover:border-zinc-700'
              }`}
            >
              <Sparkles size={12} />
              <span>{autoArpeggio ? 'Stop Sweep' : 'Pitch Sweep'}</span>
            </button>

            <button
              type="button"
              onClick={() => setDockOpen((o) => !o)}
              className="h-7 px-2.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <span>{dockOpen ? 'Hide Catalog' : `${ALL_3D_INSTRUMENTS.length} Models`}</span>
              {dockOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            </button>
          </div>
        </div>

        {/* Collapsible 128 GM + 10 Drum Kits + Retro Chips Catalog */}
        {dockOpen && (
          <div className="p-3 flex flex-col gap-2.5 max-h-[250px]">
            {/* Search & Family Filter Strip */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-shrink-0 w-52">
                <Search size={13} className="absolute left-2.5 top-2 text-zinc-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search GM, Kits, or Chips..."
                  className="w-full h-7 pl-7 pr-2 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-cyan-500/60"
                />
              </div>

              <div className="flex-1 flex items-center gap-1 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedFamily('All')}
                  className={`px-2 py-1 rounded text-[10px] font-semibold whitespace-nowrap cursor-pointer transition ${
                    selectedFamily === 'All'
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                      : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                  }`}
                >
                  All ({ALL_3D_INSTRUMENTS.length})
                </button>
                {GM_FAMILIES.map((fam) => (
                  <button
                    key={fam}
                    type="button"
                    onClick={() => setSelectedFamily(fam)}
                    className={`px-2 py-1 rounded text-[10px] font-semibold whitespace-nowrap cursor-pointer transition ${
                      selectedFamily === fam
                        ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                        : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {fam}
                  </button>
                ))}
              </div>
            </div>

            {/* Scrollable Instrument Cards Grid */}
            <div className="overflow-y-auto grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-1.5 pr-1">
              {filteredCatalog.map((spec) => {
                const isSelected = spec.id === selectedInstId && stageMode === 'solo';
                return (
                  <button
                    key={spec.id}
                    type="button"
                    onClick={() => handleSelectInstrument(spec, true)}
                    className={`text-left px-2.5 py-1.5 rounded-lg border transition cursor-pointer flex flex-col gap-0.5 ${
                      isSelected
                        ? 'bg-cyan-500/15 border-cyan-400/60 text-white'
                        : 'bg-zinc-900/75 border-zinc-800/80 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900'
                    }`}
                    title={`${spec.family}: ${spec.chipBadge ? spec.chipBadge : `.${spec.program1}`} - ${spec.name}${spec.alias ? ` (${spec.alias})` : ''}`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] font-mono text-cyan-400 font-bold">
                        {spec.chipBadge
                          ? spec.family === 'Retro Chips & Synths'
                            ? `CHIP ${spec.chipBadge}`
                            : spec.chipBadge
                          : spec.isDrumKit
                            ? `CH10 .${spec.program1}`
                            : `.${spec.program1}`}
                      </span>
                      <span
                        className="w-2.5 h-2.5 rounded-sm border border-white/20 flex-shrink-0"
                        style={{ backgroundColor: spec.primaryHex }}
                      />
                    </div>
                    <span className="text-[11px] font-semibold truncate">{spec.name}</span>
                    <span className="text-[9px] text-zinc-500 truncate">
                      {spec.alias ? spec.alias : spec.family}
                    </span>
                  </button>
                );
              })}
              {filteredCatalog.length === 0 && (
                <div className="col-span-full py-4 text-center text-xs text-zinc-500">
                  No GM instruments match &ldquo;{searchQuery}&rdquo;.
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
