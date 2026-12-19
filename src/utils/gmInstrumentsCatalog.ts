export type GmFamilyName =
  | 'Piano'
  | 'Chromatic Percussion'
  | 'Organ'
  | 'Guitar'
  | 'Bass'
  | 'Strings'
  | 'Ensemble'
  | 'Brass'
  | 'Reed'
  | 'Pipe'
  | 'Synth Lead'
  | 'Synth Pad'
  | 'Synth Effects'
  | 'Ethnic'
  | 'Percussive'
  | 'Sound Effects'
  | 'Drum Kits'
  | 'Retro Chips & Synths';

export type Instrument3DArchetype =
  | 'grand-piano'
  | 'upright-piano'
  | 'electric-piano'
  | 'dx-fm-piano'
  | 'harpsichord'
  | 'clavinet'
  | 'celesta'
  | 'vibraphone'
  | 'mallet-bars'
  | 'music-box'
  | 'tubular-bells'
  | 'dulcimer'
  | 'drawbar-organ'
  | 'church-organ'
  | 'reed-organ'
  | 'accordion'
  | 'harmonica'
  | 'acoustic-guitar'
  | 'jazz-guitar'
  | 'electric-guitar'
  | 'les-paul-guitar'
  | 'v-guitar'
  | 'upright-bass'
  | 'electric-bass'
  | 'synth-bass'
  | 'synth-bass-303'
  | 'bowed-string'
  | 'cello'
  | 'pizzicato-strings'
  | 'orchestral-harp'
  | 'timpani'
  | 'string-ensemble'
  | 'choir-stage'
  | 'orchestra-hit'
  | 'trumpet'
  | 'trombone'
  | 'tuba'
  | 'french-horn'
  | 'brass-section'
  | 'synth-brass'
  | 'saxophone'
  | 'soprano-sax'
  | 'bari-sax'
  | 'oboe'
  | 'english-horn'
  | 'clarinet'
  | 'eb-clarinet'
  | 'bass-clarinet'
  | 'woodwind-reed'
  | 'shehnai'
  | 'bassoon'
  | 'flute'
  | 'piccolo'
  | 'recorder'
  | 'alto-recorder'
  | 'tenor-recorder'
  | 'shakuhachi'
  | 'pan-flute'
  | 'blown-bottle'
  | 'whistle'
  | 'ocarina-whistle'
  | 'synth-lead'
  | 'keytar'
  | 'synth-pad'
  | 'synth-fx'
  | 'sfx-rain-crystal'
  | 'sitar'
  | 'banjo'
  | 'shamisen-koto'
  | 'kalimba'
  | 'bagpipe'
  | 'hand-bell'
  | 'steel-drum'
  | 'woodblock'
  | 'taiko-tom'
  | 'synth-drum'
  | 'cymbal'
  | 'sfx-fret-breath'
  | 'sfx-breath-mic'
  | 'sfx-seashore'
  | 'sfx-bird'
  | 'sfx-telephone'
  | 'sfx-helicopter'
  | 'sfx-applause'
  | 'sfx-gunshot'
  | 'drum-kit-acoustic'
  | 'drum-kit-electronic'
  | 'drum-kit-808'
  | 'drum-kit-orchestra'
  | 'drum-kit-sfx'
  | 'chip-c64-sid'
  | 'chip-sega-ym2612'
  | 'chip-opl3-ymf262'
  | 'chip-nes-2a03'
  | 'chip-nes-drums'
  | 'chip-nes-dpcm-piano'
  | 'chip-nes-triangle'
  | 'chip-dmg-gameboy'
  | 'chip-virtual-dac';

export type PitchMotionProfile =
  | 'keyboard-spread'
  | 'mallet-bar'
  | 'bellows-air'
  | 'fret-neck'
  | 'bow-position'
  | 'slide-extension'
  | 'valve-combo'
  | 'tone-hole'
  | 'oscillator-orbit'
  | 'fx-kinetic'
  | 'drum-kit-hit';

export interface GmInstrumentSpec {
  id: string;
  program1: number; // 1..128 (or badge number for chips)
  program0: number; // 0..127
  isDrumKit: boolean;
  chipBadge?: string;
  name: string;
  standardName: string;
  alias?: string;
  family: GmFamilyName;
  archetype: Instrument3DArchetype;
  pitchMotion: PitchMotionProfile;
  primaryHex: string;
  secondaryHex: string;
  accentHex: string;
  minMidi: number;
  maxMidi: number;
  defaultMidi: number;
  scaleFactor: number;
  variantSeed: number;
}

export const GM_FAMILIES: GmFamilyName[] = [
  'Piano',
  'Chromatic Percussion',
  'Organ',
  'Guitar',
  'Bass',
  'Strings',
  'Ensemble',
  'Brass',
  'Reed',
  'Pipe',
  'Synth Lead',
  'Synth Pad',
  'Synth Effects',
  'Ethnic',
  'Percussive',
  'Sound Effects',
  'Drum Kits',
  'Retro Chips & Synths',
];

interface RawGmDef {
  p: number;
  name: string;
  standardName?: string;
  alias?: string;
  family: GmFamilyName;
  archetype: Instrument3DArchetype;
  pitchMotion: PitchMotionProfile;
  primary: string;
  secondary: string;
  accent: string;
  minMidi: number;
  maxMidi: number;
  defaultMidi: number;
  scale?: number;
}

const RAW_GM_128: RawGmDef[] = [
  // .1 - .8 Piano
  { p: 1, name: 'Grand Slam', standardName: 'Acoustic Grand Piano', family: 'Piano', archetype: 'grand-piano', pitchMotion: 'keyboard-spread', primary: '#18181b', secondary: '#d4af37', accent: '#38bdf8', minMidi: 21, maxMidi: 108, defaultMidi: 60, scale: 1.08 },
  { p: 2, name: 'Bright Acoustic', standardName: 'Bright Acoustic Piano', family: 'Piano', archetype: 'upright-piano', pitchMotion: 'keyboard-spread', primary: '#6d3b1e', secondary: '#e5c158', accent: '#22d3ee', minMidi: 21, maxMidi: 108, defaultMidi: 64, scale: 1.02 },
  { p: 3, name: 'Electric Sonic', standardName: 'Electric Grand Piano', family: 'Piano', archetype: 'grand-piano', pitchMotion: 'keyboard-spread', primary: '#1e293b', secondary: '#94a3b8', accent: '#60a5fa', minMidi: 28, maxMidi: 103, defaultMidi: 60, scale: 0.96 },
  { p: 4, name: 'Honky-Tank', standardName: 'Honky-tonk Piano', family: 'Piano', archetype: 'upright-piano', pitchMotion: 'keyboard-spread', primary: '#78350f', secondary: '#b45309', accent: '#f59e0b', minMidi: 21, maxMidi: 108, defaultMidi: 62, scale: 1.0 },
  { p: 5, name: 'Electric 1', standardName: 'Electric Piano 1', family: 'Piano', archetype: 'electric-piano', pitchMotion: 'keyboard-spread', primary: '#27272a', secondary: '#d4d4d8', accent: '#f59e0b', minMidi: 28, maxMidi: 103, defaultMidi: 60, scale: 0.95 },
  { p: 6, name: 'Electric 2', standardName: 'Electric Piano 2', alias: '⚡ 2', family: 'Piano', archetype: 'dx-fm-piano', pitchMotion: 'keyboard-spread', primary: '#1e1b4b', secondary: '#10b981', accent: '#22d3ee', minMidi: 28, maxMidi: 103, defaultMidi: 64, scale: 0.95 },
  { p: 7, name: 'Harpsichord', family: 'Piano', archetype: 'harpsichord', pitchMotion: 'keyboard-spread', primary: '#451a03', secondary: '#eab308', accent: '#fbbf24', minMidi: 29, maxMidi: 89, defaultMidi: 60, scale: 1.0 },
  { p: 8, name: 'Clavinet', family: 'Piano', archetype: 'clavinet', pitchMotion: 'keyboard-spread', primary: '#572613', secondary: '#d97706', accent: '#fb923c', minMidi: 28, maxMidi: 88, defaultMidi: 55, scale: 0.92 },

  // .9 - .16 Chromatic Percussion (Chromatic Predation)
  { p: 9, name: 'Celestal', standardName: 'Celesta', family: 'Chromatic Percussion', archetype: 'celesta', pitchMotion: 'keyboard-spread', primary: '#581c87', secondary: '#e2e8f0', accent: '#c084fc', minMidi: 60, maxMidi: 108, defaultMidi: 72, scale: 0.9 },
  { p: 10, name: 'Glockenspiel', family: 'Chromatic Percussion', archetype: 'mallet-bars', pitchMotion: 'mallet-bar', primary: '#334155', secondary: '#e2e8f0', accent: '#38bdf8', minMidi: 72, maxMidi: 108, defaultMidi: 84, scale: 0.85 },
  { p: 11, name: 'Music Boxes', standardName: 'Music Box', family: 'Chromatic Percussion', archetype: 'music-box', pitchMotion: 'mallet-bar', primary: '#7c2d12', secondary: '#fbbf24', accent: '#fde047', minMidi: 60, maxMidi: 103, defaultMidi: 76, scale: 0.82 },
  { p: 12, name: 'Vibraphone', family: 'Chromatic Percussion', archetype: 'vibraphone', pitchMotion: 'mallet-bar', primary: '#1e293b', secondary: '#cbd5e1', accent: '#22d3ee', minMidi: 53, maxMidi: 89, defaultMidi: 67, scale: 1.05 },
  { p: 13, name: 'Marimba', family: 'Chromatic Percussion', archetype: 'mallet-bars', pitchMotion: 'mallet-bar', primary: '#6b2f16', secondary: '#9a3412', accent: '#f97316', minMidi: 45, maxMidi: 96, defaultMidi: 60, scale: 1.08 },
  { p: 14, name: 'Xylophone', family: 'Chromatic Percussion', archetype: 'mallet-bars', pitchMotion: 'mallet-bar', primary: '#854d0e', secondary: '#b45309', accent: '#eab308', minMidi: 65, maxMidi: 108, defaultMidi: 74, scale: 0.96 },
  { p: 15, name: 'Tubular Bells', family: 'Chromatic Percussion', archetype: 'tubular-bells', pitchMotion: 'mallet-bar', primary: '#475569', secondary: '#eab308', accent: '#fde047', minMidi: 60, maxMidi: 79, defaultMidi: 67, scale: 1.12 },
  { p: 16, name: 'Dulcimer', family: 'Chromatic Percussion', archetype: 'dulcimer', pitchMotion: 'mallet-bar', primary: '#713f12', secondary: '#d4af37', accent: '#f59e0b', minMidi: 48, maxMidi: 91, defaultMidi: 62, scale: 0.94 },

  // .17 - .24 Organ
  { p: 17, name: 'Drawbar Organ', family: 'Organ', archetype: 'drawbar-organ', pitchMotion: 'keyboard-spread', primary: '#78350f', secondary: '#d4d4d8', accent: '#f59e0b', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 1.05 },
  { p: 18, name: 'Percussive Organ', family: 'Organ', archetype: 'drawbar-organ', pitchMotion: 'keyboard-spread', primary: '#451a03', secondary: '#facc15', accent: '#fb923c', minMidi: 36, maxMidi: 96, defaultMidi: 62, scale: 1.02 },
  { p: 19, name: 'Rock Organ', family: 'Organ', archetype: 'drawbar-organ', pitchMotion: 'keyboard-spread', primary: '#7f1d1d', secondary: '#e4e4e7', accent: '#ef4444', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 1.04 },
  { p: 20, name: 'Church Organ', family: 'Organ', archetype: 'church-organ', pitchMotion: 'keyboard-spread', primary: '#3f2314', secondary: '#cbd5e1', accent: '#fbbf24', minMidi: 24, maxMidi: 96, defaultMidi: 55, scale: 1.16 },
  { p: 21, name: 'Reed Organ', family: 'Organ', archetype: 'reed-organ', pitchMotion: 'bellows-air', primary: '#5c2d16', secondary: '#b45309', accent: '#fde68a', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 0.98 },
  { p: 22, name: 'Accordion', family: 'Organ', archetype: 'accordion', pitchMotion: 'bellows-air', primary: '#991b1b', secondary: '#f4f4f5', accent: '#38bdf8', minMidi: 48, maxMidi: 89, defaultMidi: 64, scale: 0.94 },
  { p: 23, name: 'Harmonica', family: 'Organ', archetype: 'harmonica', pitchMotion: 'bellows-air', primary: '#94a3b8', secondary: '#1e293b', accent: '#22d3ee', minMidi: 60, maxMidi: 96, defaultMidi: 72, scale: 0.85 },
  { p: 24, name: 'Tango Accordion', family: 'Organ', archetype: 'accordion', pitchMotion: 'bellows-air', primary: '#18181b', secondary: '#d4af37', accent: '#f43f5e', minMidi: 48, maxMidi: 89, defaultMidi: 60, scale: 0.94 },

  // .25 - .32 Guitar
  { p: 25, name: 'Acoustic Guitar (Nylon)', family: 'Guitar', archetype: 'acoustic-guitar', pitchMotion: 'fret-neck', primary: '#92400e', secondary: '#f5d0a9', accent: '#f59e0b', minMidi: 40, maxMidi: 84, defaultMidi: 55, scale: 1.0 },
  { p: 26, name: 'Acoustic Guitar (Steel)', family: 'Guitar', archetype: 'acoustic-guitar', pitchMotion: 'fret-neck', primary: '#7c2d12', secondary: '#fde68a', accent: '#fbbf24', minMidi: 40, maxMidi: 88, defaultMidi: 57, scale: 1.02 },
  { p: 27, name: 'Electric Guitar (Jazz)', family: 'Guitar', archetype: 'jazz-guitar', pitchMotion: 'fret-neck', primary: '#9a3412', secondary: '#d4af37', accent: '#38bdf8', minMidi: 40, maxMidi: 86, defaultMidi: 55, scale: 1.0 },
  { p: 28, name: 'Electric Guitar (Clean)', family: 'Guitar', archetype: 'electric-guitar', pitchMotion: 'fret-neck', primary: '#0284c7', secondary: '#f8fafc', accent: '#38bdf8', minMidi: 40, maxMidi: 88, defaultMidi: 60, scale: 0.98 },
  { p: 29, name: 'Electric Guitar (Muted)', family: 'Guitar', archetype: 'electric-guitar', pitchMotion: 'fret-neck', primary: '#334155', secondary: '#94a3b8', accent: '#22c55e', minMidi: 40, maxMidi: 84, defaultMidi: 52, scale: 0.98 },
  { p: 30, name: 'Overdriven Guitar', alias: 'Overdrive Guitar', family: 'Guitar', archetype: 'les-paul-guitar', pitchMotion: 'fret-neck', primary: '#b45309', secondary: '#fde68a', accent: '#fb923c', minMidi: 40, maxMidi: 88, defaultMidi: 57, scale: 1.0 },
  { p: 31, name: 'Distortion Guitar', family: 'Guitar', archetype: 'v-guitar', pitchMotion: 'fret-neck', primary: '#991b1b', secondary: '#09090b', accent: '#ef4444', minMidi: 40, maxMidi: 91, defaultMidi: 52, scale: 1.04 },
  { p: 32, name: 'Guitar Harmonics', family: 'Guitar', archetype: 'electric-guitar', pitchMotion: 'fret-neck', primary: '#312e81', secondary: '#e2e8f0', accent: '#22d3ee', minMidi: 52, maxMidi: 96, defaultMidi: 72, scale: 0.98 },

  // .33 - .40 Bass
  { p: 33, name: 'Acoustic Bass', family: 'Bass', archetype: 'upright-bass', pitchMotion: 'bow-position', primary: '#78350f', secondary: '#1c1917', accent: '#f59e0b', minMidi: 24, maxMidi: 62, defaultMidi: 38, scale: 1.15 },
  { p: 34, name: 'Electric Bass (Finger)', family: 'Bass', archetype: 'electric-bass', pitchMotion: 'fret-neck', primary: '#1e3a8a', secondary: '#e2e8f0', accent: '#38bdf8', minMidi: 28, maxMidi: 67, defaultMidi: 40, scale: 1.04 },
  { p: 35, name: 'Electric Bass (Pick)', family: 'Bass', archetype: 'electric-bass', pitchMotion: 'fret-neck', primary: '#18181b', secondary: '#f4f4f5', accent: '#f97316', minMidi: 28, maxMidi: 67, defaultMidi: 43, scale: 1.04 },
  { p: 36, name: 'Fretless Bass', family: 'Bass', archetype: 'electric-bass', pitchMotion: 'fret-neck', primary: '#713f12', secondary: '#27272a', accent: '#10b981', minMidi: 28, maxMidi: 67, defaultMidi: 41, scale: 1.04 },
  { p: 37, name: 'Slap Bass 1', family: 'Bass', archetype: 'electric-bass', pitchMotion: 'fret-neck', primary: '#0f766e', secondary: '#f8fafc', accent: '#2dd4bf', minMidi: 28, maxMidi: 67, defaultMidi: 36, scale: 1.06 },
  { p: 38, name: 'Slap Bass 2', family: 'Bass', archetype: 'electric-bass', pitchMotion: 'fret-neck', primary: '#6d28d9', secondary: '#e4e4e7', accent: '#c084fc', minMidi: 28, maxMidi: 67, defaultMidi: 38, scale: 1.06 },
  { p: 39, name: 'Synth Bass 1', family: 'Bass', archetype: 'synth-bass-303', pitchMotion: 'oscillator-orbit', primary: '#94a3b8', secondary: '#1e293b', accent: '#22d3ee', minMidi: 24, maxMidi: 67, defaultMidi: 36, scale: 0.98 },
  { p: 40, name: 'Synth Bass 2', family: 'Bass', archetype: 'synth-bass', pitchMotion: 'oscillator-orbit', primary: '#3b0764', secondary: '#c026d3', accent: '#f472b6', minMidi: 24, maxMidi: 67, defaultMidi: 38, scale: 0.98 },

  // .41 - .48 Strings
  { p: 41, name: 'Violin', family: 'Strings', archetype: 'bowed-string', pitchMotion: 'bow-position', primary: '#9a3412', secondary: '#1c1917', accent: '#fbbf24', minMidi: 55, maxMidi: 103, defaultMidi: 69, scale: 0.88 },
  { p: 42, name: 'Viola', family: 'Strings', archetype: 'bowed-string', pitchMotion: 'bow-position', primary: '#7c2d12', secondary: '#27272a', accent: '#f59e0b', minMidi: 48, maxMidi: 91, defaultMidi: 62, scale: 0.95 },
  { p: 43, name: 'Cello', family: 'Strings', archetype: 'cello', pitchMotion: 'bow-position', primary: '#6b2710', secondary: '#18181b', accent: '#fb923c', minMidi: 36, maxMidi: 84, defaultMidi: 52, scale: 1.08 },
  { p: 44, name: 'Contrabass', family: 'Strings', archetype: 'upright-bass', pitchMotion: 'bow-position', primary: '#451a03', secondary: '#09090b', accent: '#d97706', minMidi: 24, maxMidi: 64, defaultMidi: 40, scale: 1.18 },
  { p: 45, name: 'Tremolo Strings', family: 'Strings', archetype: 'string-ensemble', pitchMotion: 'bow-position', primary: '#7f1d1d', secondary: '#d4af37', accent: '#f87171', minMidi: 36, maxMidi: 96, defaultMidi: 64, scale: 1.05 },
  { p: 46, name: 'Pizzicato Strings', family: 'Strings', archetype: 'pizzicato-strings', pitchMotion: 'bow-position', primary: '#854d0e', secondary: '#fef3c7', accent: '#22c55e', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 0.96 },
  { p: 47, name: 'Orchestral Strings', alias: 'Orchestral Harp', family: 'Strings', archetype: 'orchestral-harp', pitchMotion: 'keyboard-spread', primary: '#92400e', secondary: '#eab308', accent: '#fef08a', minMidi: 24, maxMidi: 103, defaultMidi: 60, scale: 1.12 },
  { p: 48, name: 'Timpani', family: 'Strings', archetype: 'timpani', pitchMotion: 'mallet-bar', primary: '#b45309', secondary: '#e7e5e4', accent: '#fbbf24', minMidi: 36, maxMidi: 60, defaultMidi: 48, scale: 1.06 },

  // .49 - .56 Ensemble
  { p: 49, name: 'String Ensemble 1', family: 'Ensemble', archetype: 'string-ensemble', pitchMotion: 'bow-position', primary: '#78350f', secondary: '#facc15', accent: '#fbbf24', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 1.08 },
  { p: 50, name: 'String Ensemble 2', family: 'Ensemble', archetype: 'string-ensemble', pitchMotion: 'bow-position', primary: '#4c1d95', secondary: '#c4b5fd', accent: '#a78bfa', minMidi: 36, maxMidi: 96, defaultMidi: 64, scale: 1.08 },
  { p: 51, name: 'Synth Strings 1', family: 'Ensemble', archetype: 'synth-pad', pitchMotion: 'oscillator-orbit', primary: '#0f172a', secondary: '#38bdf8', accent: '#22d3ee', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 1.0 },
  { p: 52, name: 'Synth Strings 2', family: 'Ensemble', archetype: 'synth-pad', pitchMotion: 'oscillator-orbit', primary: '#1e1b4b', secondary: '#818cf8', accent: '#c084fc', minMidi: 36, maxMidi: 96, defaultMidi: 64, scale: 1.0 },
  { p: 53, name: 'Choir Aahs', family: 'Ensemble', archetype: 'choir-stage', pitchMotion: 'oscillator-orbit', primary: '#4338ca', secondary: '#e0e7ff', accent: '#38bdf8', minMidi: 48, maxMidi: 84, defaultMidi: 64, scale: 1.0 },
  { p: 54, name: 'Voice Oohs', family: 'Ensemble', archetype: 'choir-stage', pitchMotion: 'oscillator-orbit', primary: '#7e22ce', secondary: '#f3e8ff', accent: '#e879f9', minMidi: 48, maxMidi: 84, defaultMidi: 67, scale: 0.96 },
  { p: 55, name: 'Synth Voice', family: 'Ensemble', archetype: 'choir-stage', pitchMotion: 'oscillator-orbit', primary: '#0f766e', secondary: '#99f6e4', accent: '#2dd4bf', minMidi: 48, maxMidi: 84, defaultMidi: 60, scale: 0.96 },
  { p: 56, name: 'Orchestra Hit', family: 'Ensemble', archetype: 'orchestra-hit', pitchMotion: 'fx-kinetic', primary: '#b91c1c', secondary: '#fbbf24', accent: '#fde047', minMidi: 48, maxMidi: 84, defaultMidi: 60, scale: 1.05 },

  // .57 - .64 Brass
  { p: 57, name: 'Trumpet', family: 'Brass', archetype: 'trumpet', pitchMotion: 'valve-combo', primary: '#eab308', secondary: '#fef08a', accent: '#f59e0b', minMidi: 52, maxMidi: 86, defaultMidi: 67, scale: 0.92 },
  { p: 58, name: 'Trombone', family: 'Brass', archetype: 'trombone', pitchMotion: 'slide-extension', primary: '#d97706', secondary: '#fde68a', accent: '#fb923c', minMidi: 40, maxMidi: 75, defaultMidi: 55, scale: 1.05 },
  { p: 59, name: 'Tuba', family: 'Brass', archetype: 'tuba', pitchMotion: 'valve-combo', primary: '#ca8a04', secondary: '#fef08a', accent: '#f59e0b', minMidi: 26, maxMidi: 58, defaultMidi: 41, scale: 1.14 },
  { p: 60, name: 'Muted Trumpet', family: 'Brass', archetype: 'trumpet', pitchMotion: 'valve-combo', primary: '#a16207', secondary: '#71717a', accent: '#fbbf24', minMidi: 52, maxMidi: 86, defaultMidi: 69, scale: 0.92 },
  { p: 61, name: 'French Horn', family: 'Brass', archetype: 'french-horn', pitchMotion: 'valve-combo', primary: '#d4af37', secondary: '#cbd5e1', accent: '#facc15', minMidi: 34, maxMidi: 77, defaultMidi: 55, scale: 1.0 },
  { p: 62, name: 'Brass Section', family: 'Brass', archetype: 'brass-section', pitchMotion: 'valve-combo', primary: '#b45309', secondary: '#fde047', accent: '#f97316', minMidi: 36, maxMidi: 84, defaultMidi: 60, scale: 1.08 },
  { p: 63, name: 'Synth Brass 1', family: 'Brass', archetype: 'synth-brass', pitchMotion: 'oscillator-orbit', primary: '#c2410c', secondary: '#38bdf8', accent: '#fb923c', minMidi: 36, maxMidi: 88, defaultMidi: 60, scale: 1.0 },
  { p: 64, name: 'Synth Brass 2', family: 'Brass', archetype: 'synth-brass', pitchMotion: 'oscillator-orbit', primary: '#7c2d12', secondary: '#f43f5e', accent: '#fbbf24', minMidi: 36, maxMidi: 88, defaultMidi: 64, scale: 1.0 },

  // .65 - .72 Reed
  { p: 65, name: 'Soprano Sax', family: 'Reed', archetype: 'soprano-sax', pitchMotion: 'tone-hole', primary: '#eab308', secondary: '#18181b', accent: '#fde047', minMidi: 56, maxMidi: 88, defaultMidi: 72, scale: 0.9 },
  { p: 66, name: 'Alto Sax', family: 'Reed', archetype: 'saxophone', pitchMotion: 'tone-hole', primary: '#d4af37', secondary: '#27272a', accent: '#fbbf24', minMidi: 49, maxMidi: 81, defaultMidi: 64, scale: 0.96 },
  { p: 67, name: 'Tenor Sax', family: 'Reed', archetype: 'saxophone', pitchMotion: 'tone-hole', primary: '#b45309', secondary: '#18181b', accent: '#f59e0b', minMidi: 44, maxMidi: 76, defaultMidi: 58, scale: 1.04 },
  { p: 68, name: 'Baritone Sax', family: 'Reed', archetype: 'bari-sax', pitchMotion: 'tone-hole', primary: '#78350f', secondary: '#eab308', accent: '#fb923c', minMidi: 36, maxMidi: 68, defaultMidi: 48, scale: 1.08 },
  { p: 69, name: 'Oboe', family: 'Reed', archetype: 'oboe', pitchMotion: 'tone-hole', primary: '#18181b', secondary: '#e4e4e7', accent: '#38bdf8', minMidi: 58, maxMidi: 91, defaultMidi: 70, scale: 0.92 },
  { p: 70, name: 'English Horn', family: 'Reed', archetype: 'english-horn', pitchMotion: 'tone-hole', primary: '#292524', secondary: '#cbd5e1', accent: '#a855f7', minMidi: 52, maxMidi: 81, defaultMidi: 64, scale: 0.98 },
  { p: 71, name: 'Bassoon', family: 'Reed', archetype: 'bassoon', pitchMotion: 'tone-hole', primary: '#7c2d12', secondary: '#e2e8f0', accent: '#f59e0b', minMidi: 34, maxMidi: 75, defaultMidi: 50, scale: 1.08 },
  { p: 72, name: 'Clarinet', alias: 'Bb Soprano Clarinet', family: 'Reed', archetype: 'clarinet', pitchMotion: 'tone-hole', primary: '#241f1c', secondary: '#e4e4e7', accent: '#22d3ee', minMidi: 50, maxMidi: 91, defaultMidi: 64, scale: 0.96 },

  // .73 - .80 Pipe
  { p: 73, name: 'Piccolo', family: 'Pipe', archetype: 'piccolo', pitchMotion: 'tone-hole', primary: '#18181b', secondary: '#f1f5f9', accent: '#38bdf8', minMidi: 74, maxMidi: 108, defaultMidi: 86, scale: 0.86 },
  { p: 74, name: 'Flute', family: 'Pipe', archetype: 'flute', pitchMotion: 'tone-hole', primary: '#cbd5e1', secondary: '#f8fafc', accent: '#22d3ee', minMidi: 60, maxMidi: 96, defaultMidi: 74, scale: 0.96 },
  { p: 75, name: 'Recorder', alias: 'Soprano Baroque Recorder', family: 'Pipe', archetype: 'recorder', pitchMotion: 'tone-hole', primary: '#92400e', secondary: '#fef3c7', accent: '#f59e0b', minMidi: 60, maxMidi: 96, defaultMidi: 72, scale: 0.94 },
  { p: 76, name: 'Pan Flute', family: 'Pipe', archetype: 'pan-flute', pitchMotion: 'tone-hole', primary: '#a16207', secondary: '#78350f', accent: '#22c55e', minMidi: 60, maxMidi: 96, defaultMidi: 72, scale: 0.94 },
  { p: 77, name: 'Blown Bottle', family: 'Pipe', archetype: 'blown-bottle', pitchMotion: 'bellows-air', primary: '#0e7490', secondary: '#a5f3fc', accent: '#38bdf8', minMidi: 60, maxMidi: 96, defaultMidi: 72, scale: 0.92 },
  { p: 78, name: 'Shakuhachi', alias: 'Skakuhachi', family: 'Pipe', archetype: 'shakuhachi', pitchMotion: 'tone-hole', primary: '#854d0e', secondary: '#422006', accent: '#fbbf24', minMidi: 57, maxMidi: 91, defaultMidi: 67, scale: 0.98 },
  { p: 79, name: 'Whistle', family: 'Pipe', archetype: 'whistle', pitchMotion: 'bellows-air', primary: '#94a3b8', secondary: '#e2e8f0', accent: '#38bdf8', minMidi: 72, maxMidi: 108, defaultMidi: 84, scale: 0.86 },
  { p: 80, name: 'Ocarina', family: 'Pipe', archetype: 'ocarina-whistle', pitchMotion: 'tone-hole', primary: '#1d4ed8', secondary: '#93c5fd', accent: '#22d3ee', minMidi: 60, maxMidi: 96, defaultMidi: 74, scale: 0.9 },

  // .81 - .88 Synth Lead
  { p: 81, name: 'Lead 1 (Square)', family: 'Synth Lead', archetype: 'synth-lead', pitchMotion: 'oscillator-orbit', primary: '#0f172a', secondary: '#38bdf8', accent: '#22d3ee', minMidi: 36, maxMidi: 108, defaultMidi: 67, scale: 0.95 },
  { p: 82, name: 'Lead 2 (Sawtooth)', family: 'Synth Lead', archetype: 'synth-lead', pitchMotion: 'oscillator-orbit', primary: '#1e1b4b', secondary: '#f43f5e', accent: '#fb7185', minMidi: 36, maxMidi: 108, defaultMidi: 64, scale: 0.95 },
  { p: 83, name: 'Lead 3 (Calliope)', family: 'Synth Lead', archetype: 'synth-lead', pitchMotion: 'oscillator-orbit', primary: '#4c1d95', secondary: '#fbbf24', accent: '#fde047', minMidi: 48, maxMidi: 103, defaultMidi: 72, scale: 0.95 },
  { p: 84, name: 'Lead 4 (Chiff)', family: 'Synth Lead', archetype: 'synth-lead', pitchMotion: 'oscillator-orbit', primary: '#0f766e', secondary: '#5eead4', accent: '#2dd4bf', minMidi: 48, maxMidi: 103, defaultMidi: 69, scale: 0.95 },
  { p: 85, name: 'Lead 5 (Charang)', family: 'Synth Lead', archetype: 'keytar', pitchMotion: 'fret-neck', primary: '#991b1b', secondary: '#e4e4e7', accent: '#f97316', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 0.98 },
  { p: 86, name: 'Lead 6 (Voice)', family: 'Synth Lead', archetype: 'synth-lead', pitchMotion: 'oscillator-orbit', primary: '#6b21a8', secondary: '#e879f9', accent: '#f0abfc', minMidi: 48, maxMidi: 96, defaultMidi: 67, scale: 0.95 },
  { p: 87, name: 'Lead 7 (Fifths)', family: 'Synth Lead', archetype: 'keytar', pitchMotion: 'fret-neck', primary: '#1e3a8a', secondary: '#60a5fa', accent: '#93c5fd', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 0.98 },
  { p: 88, name: 'Lead 8 (Bass + Lead)', family: 'Synth Lead', archetype: 'keytar', pitchMotion: 'fret-neck', primary: '#18181b', secondary: '#10b981', accent: '#34d399', minMidi: 24, maxMidi: 96, defaultMidi: 55, scale: 1.0 },

  // .89 - .96 Synth Pad
  { p: 89, name: 'Pad 1 (New Age)', family: 'Synth Pad', archetype: 'synth-pad', pitchMotion: 'oscillator-orbit', primary: '#0f172a', secondary: '#2dd4bf', accent: '#5eead4', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 1.0 },
  { p: 90, name: 'Pad 2 (Warm)', family: 'Synth Pad', archetype: 'synth-pad', pitchMotion: 'oscillator-orbit', primary: '#451a03', secondary: '#fb923c', accent: '#fdba74', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 1.0 },
  { p: 91, name: 'Pad 3 (Polysynth)', family: 'Synth Pad', archetype: 'synth-pad', pitchMotion: 'oscillator-orbit', primary: '#1e1b4b', secondary: '#818cf8', accent: '#38bdf8', minMidi: 36, maxMidi: 96, defaultMidi: 64, scale: 1.0 },
  { p: 92, name: 'Pad 4 (Choir)', family: 'Synth Pad', archetype: 'choir-stage', pitchMotion: 'oscillator-orbit', primary: '#3b0764', secondary: '#d8b4fe', accent: '#e879f9', minMidi: 48, maxMidi: 96, defaultMidi: 64, scale: 1.0 },
  { p: 93, name: 'Pad 5 (Bowed)', family: 'Synth Pad', archetype: 'synth-pad', pitchMotion: 'oscillator-orbit', primary: '#064e3b', secondary: '#6ee7b7', accent: '#34d399', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 1.0 },
  { p: 94, name: 'Pad 6 (Metallic)', family: 'Synth Pad', archetype: 'synth-pad', pitchMotion: 'oscillator-orbit', primary: '#334155', secondary: '#e2e8f0', accent: '#38bdf8', minMidi: 36, maxMidi: 96, defaultMidi: 62, scale: 1.0 },
  { p: 95, name: 'Pad 7 (Halo)', family: 'Synth Pad', archetype: 'synth-pad', pitchMotion: 'oscillator-orbit', primary: '#1e293b', secondary: '#fde047', accent: '#fef08a', minMidi: 48, maxMidi: 96, defaultMidi: 67, scale: 1.02 },
  { p: 96, name: 'Pad 8 (Sweep)', family: 'Synth Pad', archetype: 'synth-pad', pitchMotion: 'oscillator-orbit', primary: '#312e81', secondary: '#22d3ee', accent: '#a855f7', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 1.02 },

  // .97 - .104 Synth Effects
  { p: 97, name: 'FX 1 (Rain)', alias: 'Ice Rain', family: 'Synth Effects', archetype: 'sfx-rain-crystal', pitchMotion: 'fx-kinetic', primary: '#082f49', secondary: '#7dd3fc', accent: '#38bdf8', minMidi: 48, maxMidi: 108, defaultMidi: 72, scale: 1.0 },
  { p: 98, name: 'FX 2 (Soundtrack)', family: 'Synth Effects', archetype: 'synth-fx', pitchMotion: 'fx-kinetic', primary: '#1e1b4b', secondary: '#a78bfa', accent: '#c084fc', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 1.04 },
  { p: 99, name: 'FX 3 (Crystal)', family: 'Synth Effects', archetype: 'sfx-rain-crystal', pitchMotion: 'fx-kinetic', primary: '#164e63', secondary: '#a5f3fc', accent: '#22d3ee', minMidi: 60, maxMidi: 108, defaultMidi: 76, scale: 0.96 },
  { p: 100, name: 'FX 4 (Atmosphere)', family: 'Synth Effects', archetype: 'synth-fx', pitchMotion: 'fx-kinetic', primary: '#064e3b', secondary: '#6ee7b7', accent: '#10b981', minMidi: 36, maxMidi: 96, defaultMidi: 60, scale: 1.02 },
  { p: 101, name: 'FX 5 (Brightness)', family: 'Synth Effects', archetype: 'sfx-rain-crystal', pitchMotion: 'fx-kinetic', primary: '#713f12', secondary: '#fef08a', accent: '#facc15', minMidi: 60, maxMidi: 108, defaultMidi: 74, scale: 0.96 },
  { p: 102, name: 'FX 6 (Goblins)', family: 'Synth Effects', archetype: 'synth-fx', pitchMotion: 'fx-kinetic', primary: '#365314', secondary: '#a3e635', accent: '#84cc16', minMidi: 36, maxMidi: 84, defaultMidi: 55, scale: 0.98 },
  { p: 103, name: 'FX 7 (Echoes)', family: 'Synth Effects', archetype: 'synth-fx', pitchMotion: 'fx-kinetic', primary: '#312e81', secondary: '#60a5fa', accent: '#22d3ee', minMidi: 48, maxMidi: 96, defaultMidi: 64, scale: 1.0 },
  { p: 104, name: 'FX 8 (Sci-fi)', family: 'Synth Effects', archetype: 'synth-fx', pitchMotion: 'fx-kinetic', primary: '#09090b', secondary: '#22d3ee', accent: '#f43f5e', minMidi: 36, maxMidi: 108, defaultMidi: 67, scale: 1.02 },

  // .105 - .112 Ethnic
  { p: 105, name: 'Sitar', family: 'Ethnic', archetype: 'sitar', pitchMotion: 'fret-neck', primary: '#92400e', secondary: '#f59e0b', accent: '#fde047', minMidi: 48, maxMidi: 84, defaultMidi: 60, scale: 1.06 },
  { p: 106, name: 'Banjo', family: 'Ethnic', archetype: 'banjo', pitchMotion: 'fret-neck', primary: '#78350f', secondary: '#f8fafc', accent: '#fbbf24', minMidi: 48, maxMidi: 84, defaultMidi: 62, scale: 0.98 },
  { p: 107, name: 'Shamisen', alias: 'Samisen', family: 'Ethnic', archetype: 'shamisen-koto', pitchMotion: 'fret-neck', primary: '#451a03', secondary: '#fef3c7', accent: '#ef4444', minMidi: 48, maxMidi: 84, defaultMidi: 60, scale: 1.0 },
  { p: 108, name: 'Koto', family: 'Ethnic', archetype: 'shamisen-koto', pitchMotion: 'mallet-bar', primary: '#7c2d12', secondary: '#e7e5e4', accent: '#fb923c', minMidi: 48, maxMidi: 88, defaultMidi: 64, scale: 1.08 },
  { p: 109, name: 'Kalimba', family: 'Ethnic', archetype: 'kalimba', pitchMotion: 'mallet-bar', primary: '#854d0e', secondary: '#cbd5e1', accent: '#22d3ee', minMidi: 60, maxMidi: 88, defaultMidi: 72, scale: 0.86 },
  { p: 110, name: 'Bagpipe', family: 'Ethnic', archetype: 'bagpipe', pitchMotion: 'bellows-air', primary: '#991b1b', secondary: '#14532d', accent: '#fbbf24', minMidi: 55, maxMidi: 84, defaultMidi: 67, scale: 1.02 },
  { p: 111, name: 'Fiddle', family: 'Ethnic', archetype: 'bowed-string', pitchMotion: 'bow-position', primary: '#b45309', secondary: '#1c1917', accent: '#f59e0b', minMidi: 55, maxMidi: 96, defaultMidi: 69, scale: 0.88 },
  { p: 112, name: 'Shehnai', alias: 'Shanai', family: 'Ethnic', archetype: 'shehnai', pitchMotion: 'tone-hole', primary: '#78350f', secondary: '#eab308', accent: '#ef4444', minMidi: 55, maxMidi: 88, defaultMidi: 67, scale: 0.9 },

  // .113 - .120 Percussive
  { p: 113, name: 'Tinkle Bell', family: 'Percussive', archetype: 'hand-bell', pitchMotion: 'mallet-bar', primary: '#eab308', secondary: '#fef08a', accent: '#38bdf8', minMidi: 72, maxMidi: 108, defaultMidi: 84, scale: 0.84 },
  { p: 114, name: 'Agogo', family: 'Percussive', archetype: 'hand-bell', pitchMotion: 'mallet-bar', primary: '#334155', secondary: '#e2e8f0', accent: '#f59e0b', minMidi: 60, maxMidi: 96, defaultMidi: 72, scale: 0.9 },
  { p: 115, name: 'Steel Drum', family: 'Percussive', archetype: 'steel-drum', pitchMotion: 'mallet-bar', primary: '#94a3b8', secondary: '#0ea5e9', accent: '#22d3ee', minMidi: 52, maxMidi: 88, defaultMidi: 67, scale: 1.0 },
  { p: 116, name: 'Woodblock', family: 'Percussive', archetype: 'woodblock', pitchMotion: 'mallet-bar', primary: '#7c2d12', secondary: '#d97706', accent: '#fbbf24', minMidi: 60, maxMidi: 96, defaultMidi: 72, scale: 0.86 },
  { p: 117, name: 'Taiko Drum', family: 'Percussive', archetype: 'taiko-tom', pitchMotion: 'mallet-bar', primary: '#7f1d1d', secondary: '#fef3c7', accent: '#fbbf24', minMidi: 36, maxMidi: 72, defaultMidi: 48, scale: 1.08 },
  { p: 118, name: 'Melodic Tom', family: 'Percussive', archetype: 'taiko-tom', pitchMotion: 'mallet-bar', primary: '#1e3a8a', secondary: '#e2e8f0', accent: '#38bdf8', minMidi: 40, maxMidi: 76, defaultMidi: 55, scale: 0.98 },
  { p: 119, name: 'Synth Drum', family: 'Percussive', archetype: 'synth-drum', pitchMotion: 'oscillator-orbit', primary: '#18181b', secondary: '#a855f7', accent: '#22d3ee', minMidi: 36, maxMidi: 84, defaultMidi: 52, scale: 0.96 },
  { p: 120, name: 'Reverse Cymbal', family: 'Percussive', archetype: 'cymbal', pitchMotion: 'fx-kinetic', primary: '#ca8a04', secondary: '#fef08a', accent: '#38bdf8', minMidi: 48, maxMidi: 96, defaultMidi: 64, scale: 0.98 },

  // .121 - .128 Sound Effects
  { p: 121, name: 'Guitar Fret Noise', family: 'Sound Effects', archetype: 'sfx-fret-breath', pitchMotion: 'fret-neck', primary: '#52525b', secondary: '#eab308', accent: '#22d3ee', minMidi: 48, maxMidi: 84, defaultMidi: 60, scale: 0.94 },
  { p: 122, name: 'Breath Noise', family: 'Sound Effects', archetype: 'sfx-breath-mic', pitchMotion: 'bellows-air', primary: '#1e293b', secondary: '#cbd5e1', accent: '#38bdf8', minMidi: 48, maxMidi: 84, defaultMidi: 64, scale: 0.95 },
  { p: 123, name: 'Seashore', family: 'Sound Effects', archetype: 'sfx-seashore', pitchMotion: 'fx-kinetic', primary: '#0369a1', secondary: '#bae6fd', accent: '#22d3ee', minMidi: 36, maxMidi: 84, defaultMidi: 60, scale: 1.02 },
  { p: 124, name: 'Bird Tweet', family: 'Sound Effects', archetype: 'sfx-bird', pitchMotion: 'fx-kinetic', primary: '#0284c7', secondary: '#fde047', accent: '#fb923c', minMidi: 60, maxMidi: 108, defaultMidi: 76, scale: 0.9 },
  { p: 125, name: 'Telephone Ring', family: 'Sound Effects', archetype: 'sfx-telephone', pitchMotion: 'fx-kinetic', primary: '#18181b', secondary: '#d4d4d8', accent: '#ef4444', minMidi: 60, maxMidi: 96, defaultMidi: 72, scale: 0.94 },
  { p: 126, name: 'Helicopter', family: 'Sound Effects', archetype: 'sfx-helicopter', pitchMotion: 'fx-kinetic', primary: '#3f6212', secondary: '#94a3b8', accent: '#facc15', minMidi: 36, maxMidi: 84, defaultMidi: 55, scale: 1.04 },
  { p: 127, name: 'Applause', family: 'Sound Effects', archetype: 'sfx-applause', pitchMotion: 'fx-kinetic', primary: '#b45309', secondary: '#fde68a', accent: '#22c55e', minMidi: 48, maxMidi: 84, defaultMidi: 60, scale: 1.0 },
  { p: 128, name: 'Gunshot', family: 'Sound Effects', archetype: 'sfx-gunshot', pitchMotion: 'fx-kinetic', primary: '#27272a', secondary: '#94a3b8', accent: '#ef4444', minMidi: 36, maxMidi: 84, defaultMidi: 52, scale: 0.96 },
];

interface RawDrumKitDef {
  p: number;
  name: string;
  alias?: string;
  archetype: Instrument3DArchetype;
  primary: string;
  secondary: string;
  accent: string;
}

const RAW_DRUM_KITS: RawDrumKitDef[] = [
  { p: 1, name: 'Drums (Standard Kit)', archetype: 'drum-kit-acoustic', primary: '#991b1b', secondary: '#e2e8f0', accent: '#fbbf24' },
  { p: 9, name: 'Drums (Room Kit)', archetype: 'drum-kit-acoustic', primary: '#1e3a8a', secondary: '#e2e8f0', accent: '#38bdf8' },
  { p: 17, name: 'Drums (Power Kit)', archetype: 'drum-kit-acoustic', primary: '#18181b', secondary: '#f4f4f5', accent: '#ef4444' },
  { p: 25, name: 'Drums (Electronic Kit)', archetype: 'drum-kit-electronic', primary: '#0f172a', secondary: '#22d3ee', accent: '#a855f7' },
  { p: 26, name: 'Drums (TR-808 Kit)', archetype: 'drum-kit-808', primary: '#27272a', secondary: '#f97316', accent: '#eab308' },
  { p: 33, name: 'Drums (Jazz Kit)', archetype: 'drum-kit-acoustic', primary: '#78350f', secondary: '#fef3c7', accent: '#f59e0b' },
  { p: 41, name: 'Drums (Brush Kit)', archetype: 'drum-kit-acoustic', primary: '#334155', secondary: '#f8fafc', accent: '#2dd4bf' },
  { p: 49, name: 'Drums (Orchestra Kit)', archetype: 'drum-kit-orchestra', primary: '#92400e', secondary: '#eab308', accent: '#fde047' },
  { p: 57, name: 'Drums (Sound Effect Kit)', archetype: 'drum-kit-sfx', primary: '#4c1d95', secondary: '#f43f5e', accent: '#22d3ee' },
  { p: 128, name: 'Drums (CM-64/CM-32L Kit)', archetype: 'drum-kit-electronic', primary: '#3f3f46', secondary: '#e4e4e7', accent: '#10b981' },
];

interface RawChipDef {
  id: string;
  p: number;
  badge: string;
  name: string;
  alias: string;
  archetype: Instrument3DArchetype;
  primary: string;
  secondary: string;
  accent: string;
  gmFallback: number;
}

const RAW_RETRO_CHIPS: RawChipDef[] = [
  { id: 'chip_c64_6581', p: 129, badge: '6581', name: 'MOS6581 (C64 SID)', alias: 'C64 Breadbin', archetype: 'chip-c64-sid', primary: '#8b7355', secondary: '#27272a', accent: '#38bdf8', gmFallback: 81 },
  { id: 'chip_c64_8580', p: 130, badge: '8580', name: 'MOS8580 (C64C SID)', alias: 'SID Filter Synth', archetype: 'chip-c64-sid', primary: '#d4d4d8', secondary: '#3f3f46', accent: '#22d3ee', gmFallback: 81 },
  { id: 'chip_ym2612', p: 131, badge: 'YM2612', name: 'YM2612 (Sega Genesis FM)', alias: '6-Ch 4-Op FM', archetype: 'chip-sega-ym2612', primary: '#18181b', secondary: '#e4e4e7', accent: '#ef4444', gmFallback: 4 },
  { id: 'chip_opl3', p: 132, badge: 'OPL3', name: 'YMF262 (OPL3 AdLib)', alias: 'SoundBlaster FM', archetype: 'chip-opl3-ymf262', primary: '#14532d', secondary: '#eab308', accent: '#22c55e', gmFallback: 5 },
  { id: 'chip_nes_2a03', p: 133, badge: '2A03', name: 'NES RP2A03 (8-Bit APU)', alias: 'Famicom / NES', archetype: 'chip-nes-2a03', primary: '#9ca3af', secondary: '#991b1b', accent: '#f43f5e', gmFallback: 80 },
  { id: 'chip_dmg', p: 134, badge: 'DMG', name: 'Game Boy DMG-01', alias: '4-Ch Pocket APU', archetype: 'chip-dmg-gameboy', primary: '#cbd5e1', secondary: '#7c2d12', accent: '#84cc16', gmFallback: 80 },
  { id: 'chip_snes_spc', p: 135, badge: 'SPC700', name: 'Sony SPC700 (SNES)', alias: '8-Ch BRR DSP', archetype: 'chip-nes-2a03', primary: '#6d28d9', secondary: '#e5e7eb', accent: '#c084fc', gmFallback: 48 },
  { id: 'chip_pokey', p: 136, badge: 'POKEY', name: 'Atari POKEY (4-Ch)', alias: 'Atari 8-Bit Synth', archetype: 'chip-opl3-ymf262', primary: '#78350f', secondary: '#18181b', accent: '#f59e0b', gmFallback: 82 },
  { id: 'chip_virtual_dac', p: 137, badge: 'DAC', name: 'Virtual DAC (PCM Sampler)', alias: '16-Bit Sampler', archetype: 'chip-virtual-dac', primary: '#1e293b', secondary: '#94a3b8', accent: '#38bdf8', gmFallback: 118 },
  { id: 'chip_vrc6', p: 138, badge: 'VRC6', name: 'Konami VRC6 Expansion', alias: 'Pulse + Sawtooth', archetype: 'chip-sega-ym2612', primary: '#7f1d1d', secondary: '#eab308', accent: '#fbbf24', gmFallback: 81 },
  { id: 'chip_ay8910', p: 139, badge: 'AY8910', name: 'AY-3-8910 / YM2149 PSG', alias: 'ZX Spectrum / MSX', archetype: 'chip-c64-sid', primary: '#09090b', secondary: '#e4e4e7', accent: '#f43f5e', gmFallback: 80 },
  { id: 'chip_mt32', p: 140, badge: 'MT-32', name: 'LA Synth Tone Module', alias: 'Desktop MIDI Synth', archetype: 'chip-virtual-dac', primary: '#27272a', secondary: '#f59e0b', accent: '#10b981', gmFallback: 98 },
  { id: 'chip_nes_triangle', p: 141, badge: '2A03 TRI', name: 'NES Triangle Bass (Hybrid)', alias: 'Famicom Sub-Bass', archetype: 'chip-nes-triangle', primary: '#7f1d1d', secondary: '#d4d4d8', accent: '#38bdf8', gmFallback: 39 },
  { id: 'chip_nes_drums', p: 142, badge: '2A03 NOI', name: 'NES Noise Drums (Hybrid)', alias: '8-Bit LFSR Drum Kit', archetype: 'chip-nes-drums', primary: '#991b1b', secondary: '#cbd5e1', accent: '#f43f5e', gmFallback: 119 },
  { id: 'chip_nes_dpcm_piano', p: 143, badge: '2A03 DMC', name: 'NES DPCM Sampler Piano', alias: '1-Bit Delta Piano', archetype: 'chip-nes-dpcm-piano', primary: '#d4d4d8', secondary: '#991b1b', accent: '#22d3ee', gmFallback: 1 },
];

export const GM_INSTRUMENTS_CATALOG: GmInstrumentSpec[] = RAW_GM_128.map((d) => ({
  id: `gm_${d.p}`,
  program1: d.p,
  program0: d.p - 1,
  isDrumKit: false,
  name: d.name,
  standardName: d.standardName || d.name,
  alias: d.alias,
  family: d.family,
  archetype: d.archetype,
  pitchMotion: d.pitchMotion,
  primaryHex: d.primary,
  secondaryHex: d.secondary,
  accentHex: d.accent,
  minMidi: d.minMidi,
  maxMidi: d.maxMidi,
  defaultMidi: d.defaultMidi,
  scaleFactor: d.scale ?? 1.0,
  variantSeed: ((d.p * 2654435761) >>> 0) % 997,
}));

export const GM_DRUM_KITS_CATALOG: GmInstrumentSpec[] = RAW_DRUM_KITS.map((d) => ({
  id: `drum_${d.p}`,
  program1: d.p,
  program0: d.p - 1,
  isDrumKit: true,
  name: d.name,
  standardName: d.name,
  alias: d.alias,
  family: 'Drum Kits',
  archetype: d.archetype,
  pitchMotion: 'drum-kit-hit',
  primaryHex: d.primary,
  secondaryHex: d.secondary,
  accentHex: d.accent,
  minMidi: 35,
  maxMidi: 81,
  defaultMidi: 36,
  scaleFactor: 1.05,
  variantSeed: ((d.p * 1103515245) >>> 0) % 997,
}));

export const RETRO_CHIPS_CATALOG: GmInstrumentSpec[] = RAW_RETRO_CHIPS.map((c, idx) => ({
  id: c.id,
  program1: c.p,
  program0: c.gmFallback,
  isDrumKit: false,
  chipBadge: c.badge,
  name: c.name,
  standardName: c.name,
  alias: c.alias,
  family: 'Retro Chips & Synths',
  archetype: c.archetype,
  pitchMotion: 'oscillator-orbit',
  primaryHex: c.primary,
  secondaryHex: c.secondary,
  accentHex: c.accent,
  minMidi: 24,
  maxMidi: 96,
  defaultMidi: 60,
  scaleFactor: 0.98,
  variantSeed: ((idx + 17) * 31337) % 997,
}));

export const EXTRA_WOODWINDS_CATALOG: GmInstrumentSpec[] = [
  {
    id: 'ww_eb_clarinet',
    program1: 72,
    program0: 71,
    isDrumKit: false,
    chipBadge: 'Eb CL',
    name: 'Eb Clarinet',
    standardName: 'Eb Sopranino Clarinet',
    alias: 'Piccolo Woodwind',
    family: 'Reed',
    archetype: 'eb-clarinet',
    pitchMotion: 'tone-hole',
    primaryHex: '#2b2420',
    secondaryHex: '#f4f4f5',
    accentHex: '#38bdf8',
    minMidi: 55,
    maxMidi: 96,
    defaultMidi: 72,
    scaleFactor: 0.88,
    variantSeed: 7201,
  },
  {
    id: 'ww_bass_clarinet',
    program1: 72,
    program0: 71,
    isDrumKit: false,
    chipBadge: 'BASS CL',
    name: 'Bass Clarinet',
    standardName: 'Bb Bass Clarinet',
    alias: 'Curved Neck & Bell',
    family: 'Reed',
    archetype: 'bass-clarinet',
    pitchMotion: 'tone-hole',
    primaryHex: '#1f1b18',
    secondaryHex: '#e2e8f0',
    accentHex: '#06b6d4',
    minMidi: 34,
    maxMidi: 76,
    defaultMidi: 48,
    scaleFactor: 1.06,
    variantSeed: 7202,
  },
  {
    id: 'ww_alto_recorder',
    program1: 75,
    program0: 74,
    isDrumKit: false,
    chipBadge: 'A-REC',
    name: 'Alto Recorder',
    standardName: 'Treble F Baroque Recorder',
    alias: 'Rosewood & Ivory',
    family: 'Pipe',
    archetype: 'alto-recorder',
    pitchMotion: 'tone-hole',
    primaryHex: '#6d2e1b',
    secondaryHex: '#fef3c7',
    accentHex: '#fbbf24',
    minMidi: 65,
    maxMidi: 96,
    defaultMidi: 74,
    scaleFactor: 1.02,
    variantSeed: 7501,
  },
  {
    id: 'ww_tenor_recorder',
    program1: 75,
    program0: 74,
    isDrumKit: false,
    chipBadge: 'T-REC',
    name: 'Tenor Recorder',
    standardName: 'Keyed C Tenor Recorder',
    alias: 'Maple & Brass Keys',
    family: 'Pipe',
    archetype: 'tenor-recorder',
    pitchMotion: 'tone-hole',
    primaryHex: '#7c3f1c',
    secondaryHex: '#eab308',
    accentHex: '#f59e0b',
    minMidi: 60,
    maxMidi: 91,
    defaultMidi: 67,
    scaleFactor: 1.08,
    variantSeed: 7502,
  },
];

export const ALL_3D_INSTRUMENTS: GmInstrumentSpec[] = [
  ...GM_INSTRUMENTS_CATALOG,
  ...EXTRA_WOODWINDS_CATALOG,
  ...GM_DRUM_KITS_CATALOG,
  ...RETRO_CHIPS_CATALOG,
];

const BY_ID_MAP = new Map<string, GmInstrumentSpec>();
ALL_3D_INSTRUMENTS.forEach((spec) => BY_ID_MAP.set(spec.id, spec));

const BY_PROGRAM0_MAP = new Map<number, GmInstrumentSpec>();
GM_INSTRUMENTS_CATALOG.forEach((spec) => BY_PROGRAM0_MAP.set(spec.program0, spec));

const DRUM_BY_PROGRAM0_MAP = new Map<number, GmInstrumentSpec>();
GM_DRUM_KITS_CATALOG.forEach((spec) => DRUM_BY_PROGRAM0_MAP.set(spec.program0, spec));

export function getGmInstrumentById(id: string): GmInstrumentSpec {
  return BY_ID_MAP.get(id) || GM_INSTRUMENTS_CATALOG[0];
}

export function getGmInstrumentByProgram(program0: number, isDrum = false): GmInstrumentSpec {
  const clamped = Math.max(0, Math.min(127, Math.round(program0)));
  if (isDrum) {
    return (
      DRUM_BY_PROGRAM0_MAP.get(clamped) ||
      GM_DRUM_KITS_CATALOG.find((k) => k.program0 >= clamped) ||
      GM_DRUM_KITS_CATALOG[0]
    );
  }
  return BY_PROGRAM0_MAP.get(clamped) || GM_INSTRUMENTS_CATALOG[0];
}

/**
 * Resolve any Aria48 channel's soundFontPreset or chip name into a 3D GM or Retro Chip instrument
 */
export function resolveChannelToGmInstrument(
  channelIndex0: number,
  soundFontPreset?: string,
  chipName?: string,
  programResolver?: (presetId?: string) => number | null,
  channelName?: string
): GmInstrumentSpec {
  const lower = (soundFontPreset || '').toLowerCase();
  const chip = (chipName || '').toLowerCase();
  const chName = (channelName || '').toLowerCase();
  const isMidiLikeChip = !chip || chip.includes('midi') || chip.includes('soundfont') || chip.includes('sf2') || chip.includes('sfe');

  // 1. Explicit drum kit presets or MIDI CH10 drums
  if (
    lower === 'gm_drums' ||
    lower === 'gm_electronic_drums' ||
    lower.startsWith('gm_drumkit_') ||
    (channelIndex0 === 9 && !lower && isMidiLikeChip)
  ) {
    if (lower === 'gm_electronic_drums') {
      return getGmInstrumentByProgram(24, true); // Electronic Kit (.25)
    }
    if (lower.startsWith('gm_drumkit_')) {
      const p = parseInt(lower.replace('gm_drumkit_', ''), 10);
      if (!Number.isNaN(p)) return getGmInstrumentByProgram(p, true);
    }
    return GM_DRUM_KITS_CATALOG[0];
  }

  // 2. Explicit GM program presets (gm_prog_XX)
  if (lower.startsWith('gm_prog_')) {
    const p = parseInt(lower.replace('gm_prog_', ''), 10);
    if (!Number.isNaN(p)) return getGmInstrumentByProgram(p, false);
  }

  // 3. Dedicated retro chip hardware channels always resolve to their matching hardware model
  //    unless the channel is explicitly MIDI/SoundFont or assigned a known gm_* preset
  const hasExplicitGmPreset = lower.startsWith('gm_');
  if (!isMidiLikeChip && !hasExplicitGmPreset) {
    if (chip.includes('6581')) return getGmInstrumentById('chip_c64_6581');
    if (chip.includes('8580') || chip.includes('sid')) return getGmInstrumentById('chip_c64_8580');
    if (chip.includes('ym2612') || chip.includes('ym2151') || chip.includes('opm') || chip.includes('genesis') || chip.includes('sega')) return getGmInstrumentById('chip_ym2612');
    if (chip.includes('ymf262') || chip.includes('opl') || chip.includes('vrc7') || chip.includes('adlib')) return getGmInstrumentById('chip_opl3');
    if (chip.includes('2a03') || chip.includes('nes') || chip.includes('famicom')) {
      if (chName.includes('noise') || chName.includes('noi') || chName.includes('drum') || (!chName && channelIndex0 === 3)) {
        return getGmInstrumentById('chip_nes_drums');
      }
      if (chName.includes('dpcm') || chName.includes('dmc') || chName.includes('delta') || chName.includes('piano') || (!chName && channelIndex0 === 4)) {
        return getGmInstrumentById('chip_nes_dpcm_piano');
      }
      if (chName.includes('tri') || (!chName && channelIndex0 === 2)) {
        return getGmInstrumentById('chip_nes_triangle');
      }
      return getGmInstrumentById('chip_nes_2a03');
    }
    if (chip.includes('fds') || chip.includes('n163') || chip.includes('namco')) return getGmInstrumentById('chip_nes_2a03');
    if (chip.includes('dmg') || chip.includes('game boy') || chip.includes('gameboy')) return getGmInstrumentById('chip_dmg');
    if (chip.includes('spc') || chip.includes('snes')) return getGmInstrumentById('chip_snes_spc');
    if (chip.includes('pokey')) return getGmInstrumentById('chip_pokey');
    if (chip.includes('dac') || chip.includes('pcm') || chip.includes('paula') || chip.includes('impulse') || chip.includes('sunvox')) return getGmInstrumentById('chip_virtual_dac');
    if (chip.includes('vrc')) return getGmInstrumentById('chip_vrc6');
    if (chip.includes('ay8910') || chip.includes('ym2149') || chip.includes('sn76489') || chip.includes('psg') || chip.includes('sunsoft')) return getGmInstrumentById('chip_ay8910');
  }

  // 4. Known SoundFont / GM preset resolved cleanly (returns null when unknown instead of lying with 0)
  if (soundFontPreset && programResolver) {
    const prog = programResolver(soundFontPreset);
    if (prog !== null && Number.isFinite(prog)) {
      if (prog === 71 && chName.includes('bass') && chName.includes('clar')) {
        return getGmInstrumentById('ww_bass_clarinet');
      }
      if (prog === 71 && (chName.includes('eb') || chName.includes('e-flat') || chName.includes('sopranino'))) {
        return getGmInstrumentById('ww_eb_clarinet');
      }
      if (prog === 74 && chName.includes('tenor')) {
        return getGmInstrumentById('ww_tenor_recorder');
      }
      if (prog === 74 && (chName.includes('alto') || chName.includes('treble'))) {
        return getGmInstrumentById('ww_alto_recorder');
      }
      return getGmInstrumentByProgram(prog, false);
    }
  }

  // 5. Infer from channel label if descriptive
  if (chName) {
    if (chName.includes('drum') || chName.includes('perc') || chName.includes('kit')) return GM_DRUM_KITS_CATALOG[0];
    if (chName.includes('bass clarinet')) return getGmInstrumentById('ww_bass_clarinet');
    if (chName.includes('eb clarinet') || chName.includes('e-flat clarinet')) return getGmInstrumentById('ww_eb_clarinet');
    if (chName.includes('clarinet')) return getGmInstrumentByProgram(71, false);
    if (chName.includes('tenor recorder')) return getGmInstrumentById('ww_tenor_recorder');
    if (chName.includes('alto recorder') || chName.includes('treble recorder')) return getGmInstrumentById('ww_alto_recorder');
    if (chName.includes('recorder')) return getGmInstrumentByProgram(74, false);
    if (chName.includes('piccolo')) return getGmInstrumentByProgram(72, false);
    if (chName.includes('flute')) return getGmInstrumentByProgram(73, false);
    if (chName.includes('oboe')) return getGmInstrumentByProgram(68, false);
    if (chName.includes('english horn')) return getGmInstrumentByProgram(69, false);
    if (chName.includes('bassoon')) return getGmInstrumentByProgram(70, false);
    if (chName.includes('soprano sax')) return getGmInstrumentByProgram(64, false);
    if (chName.includes('tenor sax')) return getGmInstrumentByProgram(66, false);
    if (chName.includes('bari sax') || chName.includes('baritone sax')) return getGmInstrumentByProgram(67, false);
    if (chName.includes('sax')) return getGmInstrumentByProgram(65, false);
    if (chName.includes('trumpet')) return getGmInstrumentByProgram(56, false);
    if (chName.includes('trombone')) return getGmInstrumentByProgram(57, false);
    if (chName.includes('tuba')) return getGmInstrumentByProgram(58, false);
    if (chName.includes('french horn')) return getGmInstrumentByProgram(60, false);
    if (chName.includes('brass')) return getGmInstrumentByProgram(61, false);
    if (chName.includes('violin')) return getGmInstrumentByProgram(40, false);
    if (chName.includes('viola')) return getGmInstrumentByProgram(41, false);
    if (chName.includes('cello')) return getGmInstrumentByProgram(42, false);
    if (chName.includes('contrabass') || chName.includes('double bass')) return getGmInstrumentByProgram(43, false);
    if (chName.includes('harp')) return getGmInstrumentByProgram(46, false);
    if (chName.includes('string')) return getGmInstrumentByProgram(48, false);
    if (chName.includes('guitar')) return getGmInstrumentByProgram(25, false);
    if (chName.includes('bass')) return getGmInstrumentByProgram(33, false);
    if (chName.includes('organ')) return getGmInstrumentByProgram(16, false);
    if (chName.includes('piano')) return getGmInstrumentByProgram(0, false);
    if (chName.includes('choir') || chName.includes('voice')) return getGmInstrumentByProgram(52, false);
  }

  // 6. Clean, deterministic fallback (never random modulo instruments)
  return isMidiLikeChip ? GM_INSTRUMENTS_CATALOG[0] : getGmInstrumentById('chip_virtual_dac');
}

export const MIDI_NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function formatMidiNoteName(midi: number): string {
  const m = Math.max(0, Math.min(127, Math.round(midi)));
  const octave = Math.floor(m / 12) - 1;
  return `${MIDI_NOTE_NAMES[m % 12]}${octave}`;
}

export const GM_DRUM_PIECE_NAMES: Record<number, { label: string; piece: 'kick' | 'snare' | 'hihat' | 'tom-low' | 'tom-mid' | 'tom-high' | 'crash' | 'ride' | 'perc' }> = {
  35: { label: 'Acoustic Bass Drum', piece: 'kick' },
  36: { label: 'Bass Drum 1', piece: 'kick' },
  37: { label: 'Side Stick', piece: 'snare' },
  38: { label: 'Acoustic Snare', piece: 'snare' },
  39: { label: 'Hand Clap', piece: 'perc' },
  40: { label: 'Electric Snare', piece: 'snare' },
  41: { label: 'Low Floor Tom', piece: 'tom-low' },
  42: { label: 'Closed Hi-Hat', piece: 'hihat' },
  43: { label: 'High Floor Tom', piece: 'tom-low' },
  44: { label: 'Pedal Hi-Hat', piece: 'hihat' },
  45: { label: 'Low Tom', piece: 'tom-low' },
  46: { label: 'Open Hi-Hat', piece: 'hihat' },
  47: { label: 'Low-Mid Tom', piece: 'tom-mid' },
  48: { label: 'Hi-Mid Tom', piece: 'tom-mid' },
  49: { label: 'Crash Cymbal 1', piece: 'crash' },
  50: { label: 'High Tom', piece: 'tom-high' },
  51: { label: 'Ride Cymbal 1', piece: 'ride' },
  52: { label: 'Chinese Cymbal', piece: 'crash' },
  53: { label: 'Ride Bell', piece: 'ride' },
  54: { label: 'Tambourine', piece: 'perc' },
  55: { label: 'Splash Cymbal', piece: 'crash' },
  56: { label: 'Cowbell', piece: 'perc' },
  57: { label: 'Crash Cymbal 2', piece: 'crash' },
  58: { label: 'Vibraslap', piece: 'perc' },
  59: { label: 'Ride Cymbal 2', piece: 'ride' },
};
