/**
 * aria_furnace_bridge.cpp
 * Headless Upstream Furnace Tracker (DivEngine) Emscripten ES6 WebAssembly / Embind Bridge
 * for Aria 48 Tracker.
 *
 * Wraps tildearrow/furnace DivEngine directly:
 * - Native file loaders: .fur, .dmf, .ftm/.dnm/.eft, .s3m, .xm, .mod, .it, .fc13/.fc14, .tfm, .mid
 * - All cycle-accurate & hardware-accurate chip cores compiled from upstream Furnace
 * - Real DivDispatchOscBuffer per-channel oscilloscopes & DivChannelState / SharedChannel telemetry
 * - Pattern extraction, seeking, tempo scaling, live note preview, FM/Wave/Sample/Macro/SID/PSG editors
 */

#include <emscripten/bind.h>
#include <emscripten/val.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

#include "engine.h"
#include "instrument.h"
#include "sample.h"
#include "song.h"
#include "sysDef.h"
#include "wavetable.h"
#include "ta-log.h"

void reportError(String what) {
  logE("%s", what.c_str());
}

using namespace emscripten;

namespace aria {

namespace {

std::string jsonEscape(const std::string& input) {
  std::string out;
  out.reserve(input.size() + 8);
  for (unsigned char c : input) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned int>(c));
          out += buf;
        } else {
          out += static_cast<char>(c);
        }
        break;
    }
  }
  return out;
}

std::string formatFurnaceNote(int furnaceNote) {
  if (furnaceNote == DIV_NOTE_OFF) return "OFF";
  if (furnaceNote == DIV_NOTE_REL) return "===";
  if (furnaceNote == DIV_MACRO_REL) return "~~~";
  if (furnaceNote < 0 || furnaceNote >= 240) return "---";
  // Furnace: 60 = C-0, 108 = C-4 -> MIDI: note - 48 (60 = C-4)
  static const char* kNotes[12] = {
    "C-", "C#", "D-", "D#", "E-", "F-", "F#", "G-", "G#", "A-", "A#", "B-"
  };
  int midi = furnaceNote - 48;
  int semitone = ((midi % 12) + 12) % 12;
  int octave = static_cast<int>(std::floor(static_cast<double>(midi) / 12.0)) - 1;
  if (octave < 0) octave = 0;
  if (octave > 9) octave = 9;
  char buf[8];
  std::snprintf(buf, sizeof(buf), "%s%d", kNotes[semitone], octave);
  return std::string(buf);
}

int mapChanDefToChipKind(int chanType, DivSystem sys) {
  if (sys == DIV_SYSTEM_C64_6581 || sys == DIV_SYSTEM_C64_8580 || sys == DIV_SYSTEM_SID2 || sys == DIV_SYSTEM_SID3) {
    return 10; // SID
  }
  if (sys == DIV_SYSTEM_NES || sys == DIV_SYSTEM_MMC5 || sys == DIV_SYSTEM_VRC6) {
    if (chanType == DIV_CH_NOISE) return 4;
    if (chanType == DIV_CH_PCM) return 5;
    if (chanType == DIV_CH_WAVE) return 3;
    return 2; // Pulse / Saw
  }
  if (sys == DIV_SYSTEM_AMIGA || chanType == DIV_CH_PCM) return 9;
  if (chanType == DIV_CH_FM || chanType == DIV_CH_OP) return 0;
  if (chanType == DIV_CH_WAVE) return 8;
  if (chanType == DIV_CH_NOISE) return 4;
  return 1; // Square / PSG
}

} // namespace

struct ChipSlotState {
  int sysId = 0x83; // .fur ID (YM2612) or DivSystem enum value
  int coreIndex = 0;
  double clockHz = 7670454.0;
  float tuningHz = 440.0f;
  float vol = 1.0f;
  float pan = 0.0f;
  bool mute = false;
  bool solo = false;
};

class AriaFurnaceEngine {
public:
  AriaFurnaceEngine() : engine_(std::make_unique<DivEngine>()) {
    channelMutes_.assign(DIV_MAX_CHANS, false);
  }

  ~AriaFurnaceEngine() {
    if (initialized_) {
      engine_->quit(false);
    }
  }

  bool init(double sampleRate, int bufferFrames) {
    if (initialized_) return true;
    sampleRate_ = sampleRate > 8000.0 ? sampleRate : 44100.0;
    bufferFrames_ = std::max(64, std::min(8192, bufferFrames));

    engine_->preInit(true);
    engine_->setAudio(DIV_AUDIO_DUMMY);
    engine_->setConf("renderPoolThreads", 0);
    engine_->setConf("audioRate", static_cast<int>(std::llround(sampleRate_)));

    if (!engine_->init()) {
      return false;
    }

    engine_->createNew(NULL, "Aria48 Furnace Rack");
    initialized_ = true;
    applyAllSystems();
    return true;
  }

  void setSampleRate(double sampleRate) {
    if (!initialized_ || sampleRate <= 8000.0) return;
    if (std::fabs(sampleRate - sampleRate_) < 1.0) return;
    sampleRate_ = sampleRate;
    bool wasPlaying = engine_->isPlaying();
    int prevOrder = engine_->getOrder();
    int prevRow = engine_->getRow();
    if (wasPlaying) {
      engine_->stop();
    }
    engine_->setConf("audioRate", static_cast<int>(std::llround(sampleRate_)));
    engine_->switchMaster(false);
    if (wasPlaying) {
      engine_->setOrder(static_cast<unsigned char>(std::max(0, prevOrder)));
      engine_->playToRow(std::max(0, prevRow));
    }
  }

  void reset() {
    if (!initialized_) return;
    engine_->stop();
    hasSongLoaded_ = false;
    engine_->createNew(NULL, "Aria48 Reset");
    applyAllSystems();
  }

  bool loadSongWithHint(uintptr_t dataPtr, int byteLength, std::string fileNameHint) {
    if (!initialized_ || dataPtr == 0 || byteLength <= 0) return false;
    engine_->stop();

    const uint8_t* raw = reinterpret_cast<const uint8_t*>(dataPtr);
    // Upstream DivEngine::load() takes ownership via delete[] f
    unsigned char* copy = new unsigned char[static_cast<size_t>(byteLength)];
    std::memcpy(copy, raw, static_cast<size_t>(byteLength));

    bool ok = engine_->load(
      copy,
      static_cast<size_t>(byteLength),
      fileNameHint.empty() ? nullptr : fileNameHint.c_str()
    );
    if (!ok) {
      hasSongLoaded_ = false;
      return false;
    }

    hasSongLoaded_ = true;
    engine_->changeSongP(0);
    engine_->calcSongTimestamps();
    if (engine_->curSubSong) {
      baseVirtualTempoN_ = std::max<short>(1, engine_->curSubSong->virtualTempoN);
      baseVirtualTempoD_ = std::max<short>(1, engine_->curSubSong->virtualTempoD);
    } else {
      baseVirtualTempoN_ = 150;
      baseVirtualTempoD_ = 150;
    }
    tempoScale_ = 1.0;

    // Sync local slots_ mirror & apply channel mutes
    slots_.clear();
    for (int i = 0; i < engine_->song.systemLen; ++i) {
      ChipSlotState slot;
      slot.sysId = static_cast<int>(DivEngine::systemToFileFur(engine_->song.system[i]));
      slot.vol = engine_->song.systemVol[i];
      slot.pan = engine_->song.systemPan[i];
      slot.tuningHz = engine_->song.tuning;
      slots_.push_back(slot);
    }
    applyChannelMutesToEngine();
    return true;
  }

  bool loadSong(uintptr_t dataPtr, int byteLength) {
    return loadSongWithHint(dataPtr, byteLength, "");
  }

  void play() {
    if (!initialized_) return;
    if (engine_->isPlaying()) return;
    engine_->play();
  }

  void stop() {
    if (!initialized_) return;
    engine_->stop();
  }

  void setTempoScale(double scale) {
    if (!initialized_ || !engine_->curSubSong) return;
    tempoScale_ = std::clamp(scale, 0.2, 4.0);
    short scaledN = static_cast<short>(std::clamp<long>(std::llround(static_cast<double>(baseVirtualTempoN_) * tempoScale_), 1L, 1000L));
    engine_->curSubSong->virtualTempoN = scaledN;
    engine_->curSubSong->virtualTempoD = baseVirtualTempoD_;
    engine_->virtualTempoChanged();
  }

  void seekToRatio(double ratio) {
    if (!initialized_ || !engine_->curSubSong) return;
    double r = std::clamp(ratio, 0.0, 0.999);
    int ordersLen = std::max(1, engine_->curSubSong->ordersLen);
    int patLen = std::max(1, engine_->curSubSong->patLen);

    double totalSec = engine_->curSubSong->ts.totalTime.toDouble();
    int targetOrder = 0;
    int targetRow = 0;

    if (totalSec > 0.05) {
      double targetSec = totalSec * r;
      double bestDiff = 1e12;
      for (int ord = 0; ord < ordersLen; ++ord) {
        for (int row = 0; row < patLen; ++row) {
          TimeMicros tm = engine_->curSubSong->ts.getTimes(ord, row);
          if (tm.seconds < 0) continue;
          double tSec = tm.toDouble();
          double diff = std::fabs(tSec - targetSec);
          if (diff < bestDiff) {
            bestDiff = diff;
            targetOrder = ord;
            targetRow = row;
          }
        }
      }
    } else {
      targetOrder = std::clamp(static_cast<int>(std::floor(r * ordersLen)), 0, ordersLen - 1);
      double ordFrac = (r * ordersLen) - targetOrder;
      targetRow = std::clamp(static_cast<int>(std::floor(ordFrac * patLen)), 0, patLen - 1);
    }

    bool wasRunning = engine_->isPlaying();
    engine_->stop();
    engine_->setOrder(static_cast<unsigned char>(targetOrder));
    if (wasRunning) {
      engine_->playToRow(targetRow);
    }
  }

  val getPlaybackProgress() {
    val obj = val::object();
    if (!initialized_ || !engine_->curSubSong) {
      obj.set("orderIdx", 0);
      obj.set("rowIdx", 0);
      obj.set("elapsedSeconds", 0.0);
      obj.set("totalSeconds", 0.0);
      obj.set("ratio", 0.0);
      obj.set("isPlaying", false);
      return obj;
    }

    int ord = static_cast<int>(engine_->getOrder());
    int row = engine_->getRow();
    TimeMicros curTime = engine_->getCurTime();
    double elapsedSec = std::max(0.0, curTime.toDouble());
    double totalSec = std::max(0.0, engine_->curSubSong->ts.totalTime.toDouble());
    double ratio = 0.0;
    if (totalSec > 0.05) {
      ratio = std::clamp(std::fmod(elapsedSec, totalSec) / totalSec, 0.0, 1.0);
    } else if (engine_->curSubSong->ordersLen > 0 && engine_->curSubSong->patLen > 0) {
      double pos = static_cast<double>(ord) + (static_cast<double>(row) / static_cast<double>(engine_->curSubSong->patLen));
      ratio = std::clamp(pos / static_cast<double>(engine_->curSubSong->ordersLen), 0.0, 1.0);
    }

    obj.set("orderIdx", ord);
    obj.set("rowIdx", row);
    obj.set("elapsedSeconds", elapsedSec);
    obj.set("totalSeconds", totalSec);
    obj.set("ratio", ratio);
    obj.set("isPlaying", engine_->isPlaying());
    return obj;
  }

  std::string getSongMetadata() {
    if (!initialized_) return "{}";
    std::ostringstream ss;
    double totalSec = engine_->curSubSong ? engine_->curSubSong->ts.totalTime.toDouble() : 0.0;
    float hz = engine_->curSubSong ? engine_->curSubSong->hz : 60.0f;
    int speed1 = engine_->curSubSong ? static_cast<int>(engine_->curSubSong->speeds.val[0]) : 6;
    int speed2 = (engine_->curSubSong && engine_->curSubSong->speeds.len > 1)
      ? static_cast<int>(engine_->curSubSong->speeds.val[1])
      : speed1;
    int vtN = engine_->curSubSong ? static_cast<int>(engine_->curSubSong->virtualTempoN) : 150;
    int vtD = engine_->curSubSong ? static_cast<int>(engine_->curSubSong->virtualTempoD) : 150;
    double avgSpeed = std::max(1.0, (static_cast<double>(speed1) + static_cast<double>(speed2)) * 0.5);
    double bpm = ((24.0 * static_cast<double>(hz)) / (4.0 * avgSpeed)) * (static_cast<double>(vtN) / std::max(1.0, static_cast<double>(vtD)));
    if (bpm < 30.0 || bpm > 480.0 || !std::isfinite(bpm)) bpm = 125.0;

    int ordersLen = engine_->curSubSong ? engine_->curSubSong->ordersLen : 1;
    int patLen = engine_->curSubSong ? engine_->curSubSong->patLen : 64;

    ss << "{";
    ss << "\"title\":\"" << jsonEscape(engine_->song.name) << "\",";
    ss << "\"author\":\"" << jsonEscape(engine_->song.author) << "\",";
    ss << "\"systemName\":\"" << jsonEscape(engine_->song.systemName) << "\",";
    ss << "\"hz\":" << hz << ",";
    ss << "\"speed1\":" << speed1 << ",";
    ss << "\"speed2\":" << speed2 << ",";
    ss << "\"bpm\":" << std::llround(bpm) << ",";
    ss << "\"ordersLen\":" << ordersLen << ",";
    ss << "\"patLen\":" << patLen << ",";
    ss << "\"channelsCount\":" << engine_->song.chans << ",";
    ss << "\"totalSeconds\":" << totalSec << ",";
    ss << "\"systems\":[";
    for (int i = 0; i < engine_->song.systemLen; ++i) {
      DivSystem sys = engine_->song.system[i];
      const char* sName = engine_->getSystemName(sys);
      unsigned short furId = DivEngine::systemToFileFur(sys);
      int chCount = engine_->getChannelCount(sys);
      if (i > 0) ss << ",";
      ss << "{";
      ss << "\"sysId\":" << static_cast<int>(furId) << ",";
      ss << "\"divSystem\":" << static_cast<int>(sys) << ",";
      ss << "\"name\":\"" << jsonEscape(sName ? sName : "System") << "\",";
      ss << "\"channels\":" << chCount << ",";
      ss << "\"vol\":" << engine_->song.systemVol[i] << ",";
      ss << "\"pan\":" << engine_->song.systemPan[i];
      ss << "}";
    }
    ss << "]}";
    return ss.str();
  }

  std::string getSongPatternsJson() {
    if (!initialized_ || !engine_->curSubSong) return "{}";
    DivSubSong* sub = engine_->curSubSong;
    int chCount = std::clamp(engine_->song.chans, 1, 48);
    int ordersCount = std::clamp(sub->ordersLen, 1, 128);
    int rowsPerPat = std::clamp(sub->patLen, 1, 256);

    std::ostringstream ss;
    ss << "{";
    ss << "\"channelsCount\":" << chCount << ",";
    ss << "\"rowsPerPat\":" << rowsPerPat << ",";
    ss << "\"channelNames\":[";
    for (int ch = 0; ch < chCount; ++ch) {
      if (ch > 0) ss << ",";
      const char* cname = engine_->getChannelName(ch);
      ss << "\"" << jsonEscape(cname ? cname : ("Ch " + std::to_string(ch + 1))) << "\"";
    }
    ss << "],";
    ss << "\"orders\":[";
    for (int ord = 0; ord < ordersCount; ++ord) {
      if (ord > 0) ss << ",";
      ss << "[";
      for (int row = 0; row < rowsPerPat; ++row) {
        if (row > 0) ss << ",";
        ss << "[";
        for (int ch = 0; ch < chCount; ++ch) {
          if (ch > 0) ss << ",";
          unsigned char patIdx = sub->orders.ord[ch][ord];
          DivPattern* pat = sub->pat[ch].getPattern(patIdx, false);
          int noteVal = pat ? pat->newData[row][DIV_PAT_NOTE] : -1;
          int insVal = pat ? pat->newData[row][DIV_PAT_INS] : -1;
          int volVal = pat ? pat->newData[row][DIV_PAT_VOL] : -1;

          std::string noteStr = "---";
          int midiNote = -1;
          if (noteVal == DIV_NOTE_OFF) {
            noteStr = "OFF";
          } else if (noteVal == DIV_NOTE_REL) {
            noteStr = "===";
          } else if (noteVal == DIV_MACRO_REL) {
            noteStr = "~~~";
          } else if (noteVal >= 0 && noteVal < 240) {
            noteStr = formatFurnaceNote(noteVal);
            midiNote = std::clamp(noteVal - 48, 0, 127);
          }

          char instStr[8] = "..";
          if (insVal >= 0 && insVal <= 255) {
            std::snprintf(instStr, sizeof(instStr), "%02X", insVal & 0xff);
          }

          char volStr[8] = "..";
          if (volVal >= 0) {
            int maxV = std::max(1, engine_->getMaxVolumeChan(ch));
            int scaled = std::clamp(static_cast<int>(std::llround((static_cast<double>(volVal) / static_cast<double>(maxV)) * 99.0)), 0, 99);
            std::snprintf(volStr, sizeof(volStr), "%02d", scaled);
          }

          std::string fxStr = "...";
          int effCols = std::clamp<int>(sub->pat[ch].effectCols, 1, 8);
          for (int k = 0; k < effCols; ++k) {
            int fx = pat ? pat->newData[row][DIV_PAT_FX(k)] : -1;
            int fv = pat ? pat->newData[row][DIV_PAT_FXVAL(k)] : -1;
            if (fx >= 0) {
              char fxBuf[12];
              std::snprintf(fxBuf, sizeof(fxBuf), "%02X%02X", fx & 0xff, std::max(0, fv) & 0xff);
              fxStr = fxBuf;
              break;
            }
          }

          ss << "{\"n\":\"" << noteStr << "\",\"m\":" << midiNote
             << ",\"i\":\"" << instStr << "\",\"v\":\"" << volStr
             << "\",\"fx\":\"" << fxStr << "\"}";
        }
        ss << "]";
      }
      ss << "]";
    }
    ss << "]}";
    return ss.str();
  }

  val getChannelNoteStates(int limit) {
    val arr = val::array();
    if (!initialized_) return arr;
    int cap = std::clamp(limit, 1, std::min(DIV_MAX_CHANS, std::max(1, engine_->song.chans)));
    for (int ch = 0; ch < cap; ++ch) {
      val item = val::object();
      DivChannelState* chState = engine_->getChanState(ch);
      SharedChannel* dState = engine_->getDispatchChanState(ch);

      bool active = false;
      double fracMidi = -1.0;
      double curHz = 0.0;

      if (dState) {
        active = dState->active && !channelMutes_[static_cast<size_t>(ch)];
        if (active) {
          if (engine_->song.compatFlags.linearPitch) {
            int nbase = dState->fixedArp
              ? ((dState->baseNoteOverride << 7) + dState->pitch + dState->pitch2)
              : (dState->baseFreq + (dState->arpOff << 7) + dState->pitch + dState->pitch2);
            double furnaceNote = static_cast<double>(nbase) / 128.0;
            fracMidi = furnaceNote - 48.0;
          } else if (dState->note >= 0 && dState->note < 240) {
            fracMidi = static_cast<double>(dState->note) - 48.0 + static_cast<double>(dState->pitch) / 64.0;
          }
        }
      } else if (chState && chState->note >= 0 && chState->note < 240) {
        active = !chState->keyOff && !channelMutes_[static_cast<size_t>(ch)];
        fracMidi = static_cast<double>(chState->note) - 48.0;
      }

      if (active && std::isfinite(fracMidi) && fracMidi >= 0.0 && fracMidi <= 127.0) {
        curHz = 440.0 * std::pow(2.0, (fracMidi - 69.0) / 12.0);
      } else {
        active = false;
        fracMidi = -1.0;
        curHz = 0.0;
      }

      int chType = engine_->getChannelType(ch);
      DivSystem sys = engine_->song.sysOfChan[ch];
      int chipKind = mapChanDefToChipKind(chType, sys);

      item.set("active", active);
      item.set("chipKind", chipKind);
      item.set("midiNote", fracMidi >= 0.0 ? fracMidi : -1.0);
      item.set("curHz", curHz);
      item.set("muted", static_cast<bool>(channelMutes_[static_cast<size_t>(ch)]));
      arr.set(ch, item);
    }
    return arr;
  }

  void setChannelMute(int channel, bool isMuted) {
    if (channel < 0 || channel >= DIV_MAX_CHANS) return;
    channelMutes_[static_cast<size_t>(channel)] = isMuted;
    if (initialized_ && channel < engine_->song.chans) {
      engine_->muteChannel(channel, isMuted);
    }
  }

  void syncChannelMutes(val flagsArray) {
    int len = flagsArray["length"].as<int>();
    int cap = std::min(len, static_cast<int>(DIV_MAX_CHANS));
    for (int i = 0; i < cap; ++i) {
      channelMutes_[static_cast<size_t>(i)] = flagsArray[i].as<bool>();
    }
    if (initialized_) {
      applyChannelMutesToEngine();
    }
  }

  void clearSystems() {
    slots_.clear();
  }

  int addSystem(int sysId, int coreIndex, double clockHz, float tuningHz) {
    ChipSlotState slot;
    slot.sysId = sysId;
    slot.coreIndex = coreIndex;
    slot.clockHz = clockHz;
    slot.tuningHz = tuningHz > 100.0f ? tuningHz : 440.0f;
    slots_.push_back(slot);
    if (initialized_) {
      applyAllSystems();
    }
    return static_cast<int>(slots_.size()) - 1;
  }

  bool removeSystem(int slotIndex) {
    if (slotIndex < 0 || slotIndex >= static_cast<int>(slots_.size())) return false;
    slots_.erase(slots_.begin() + slotIndex);
    if (initialized_) {
      applyAllSystems();
    }
    return true;
  }

  void setCore(int slotIndex, const std::string& coreName) {
    if (slotIndex < 0 || slotIndex >= static_cast<int>(slots_.size())) return;
    std::string lower = coreName;
    std::transform(lower.begin(), lower.end(), lower.begin(), ::tolower);

    bool useYmfm = lower.find("ymfm") != std::string::npos;
    bool useNuked = lower.find("nuked") != std::string::npos;
    bool useResidFp = lower.find("residfp") != std::string::npos;
    bool useNsfPlay = lower.find("nsfplay") != std::string::npos;
    bool useAsap = lower.find("asap") != std::string::npos;

    if (useYmfm) {
      engine_->setConf("ym2612Core", 1);
      engine_->setConf("opl3Core", 1);
    } else if (useNuked) {
      engine_->setConf("ym2612Core", 0);
      engine_->setConf("opl3Core", 0);
    }
    if (useResidFp) {
      engine_->setConf("c64Core", 0);
    } else if (lower.find("resid") != std::string::npos) {
      engine_->setConf("c64Core", 1);
    }
    if (useNsfPlay) {
      engine_->setConf("nesCore", 1);
    } else if (lower.find("punes") != std::string::npos) {
      engine_->setConf("nesCore", 0);
    }
    if (useAsap) {
      engine_->setConf("pokeyCore", 0);
    } else if (lower.find("mzpokey") != std::string::npos) {
      engine_->setConf("pokeyCore", 1);
    }

    slots_[static_cast<size_t>(slotIndex)].coreIndex = (useYmfm || useNsfPlay || useResidFp) ? 1 : 0;
    if (initialized_ && !hasSongLoaded_) {
      applyAllSystems();
    }
  }

  void setClock(int slotIndex, double clockHz) {
    if (slotIndex < 0 || slotIndex >= static_cast<int>(slots_.size())) return;
    slots_[static_cast<size_t>(slotIndex)].clockHz = clockHz;
    if (initialized_ && slotIndex < engine_->song.systemLen) {
      int sel = (clockHz < 3560000.0 || (clockHz > 7590000.0 && clockHz < 7620000.0) || (clockHz > 1600000.0 && clockHz < 1680000.0)) ? 1 : 0;
      engine_->song.systemFlags[slotIndex].set("clockSel", sel);
      engine_->updateSysFlags(slotIndex, false, false);
    }
  }

  void setTuning(int slotIndex, float tuningHz) {
    if (slotIndex < 0 || slotIndex >= static_cast<int>(slots_.size())) return;
    slots_[static_cast<size_t>(slotIndex)].tuningHz = tuningHz > 100.0f ? tuningHz : 440.0f;
    if (initialized_) {
      engine_->song.tuning = slots_[static_cast<size_t>(slotIndex)].tuningHz;
    }
  }

  void setChipMix(int slotIndex, float vol, float pan, bool mute, bool solo) {
    if (slotIndex < 0 || slotIndex >= static_cast<int>(slots_.size())) return;
    slots_[static_cast<size_t>(slotIndex)].vol = std::clamp(vol, 0.0f, 2.0f);
    slots_[static_cast<size_t>(slotIndex)].pan = std::clamp(pan, -1.0f, 1.0f);
    slots_[static_cast<size_t>(slotIndex)].mute = mute;
    slots_[static_cast<size_t>(slotIndex)].solo = solo;
    if (initialized_ && slotIndex < engine_->song.systemLen) {
      bool anySolo = false;
      for (const auto& s : slots_) {
        if (s.solo) { anySolo = true; break; }
      }
      for (size_t i = 0; i < slots_.size() && i < static_cast<size_t>(engine_->song.systemLen); ++i) {
        bool isMuted = slots_[i].mute || (anySolo && !slots_[i].solo);
        engine_->song.systemVol[i] = isMuted ? 0.0f : slots_[i].vol;
        engine_->song.systemPan[i] = slots_[i].pan;
      }
    }
  }

  void noteOn(int channel, int midiNote, int velocity, int instIndex) {
    if (!initialized_) return;
    int maxCh = std::max(0, engine_->getTotalChannelCount() - 1);
    int ch = std::clamp(channel, 0, maxCh);
    // Aria sends MIDI note (60 = C-4); Furnace expects 108 = C-4 (60 = C-0)
    int furnaceNote = std::clamp(midiNote + 48, 0, 179);
    int vel = std::clamp(velocity, 1, 127);
    int ins = std::max(-1, instIndex);
    engine_->noteOn(ch, ins, furnaceNote, vel);
  }

  void noteOff(int channel) {
    if (!initialized_) return;
    int maxCh = std::max(0, engine_->getTotalChannelCount() - 1);
    int ch = std::clamp(channel, 0, maxCh);
    engine_->noteOff(ch);
  }

  void setEffect(int channel, int effectId, int effectVal) {
    if (!initialized_) return;
    int maxCh = std::max(0, engine_->getTotalChannelCount() - 1);
    int ch = std::clamp(channel, 0, maxCh);
    switch (effectId) {
      case 0x00: engine_->dispatchCmd(DivCommand(DIV_CMD_HINT_ARPEGGIO, ch, (effectVal >> 4) & 0x0f, effectVal & 0x0f)); break;
      case 0x01: engine_->dispatchCmd(DivCommand(DIV_CMD_NOTE_PORTA, ch, effectVal, 1)); break;
      case 0x02: engine_->dispatchCmd(DivCommand(DIV_CMD_NOTE_PORTA, ch, effectVal, 0)); break;
      case 0x03: engine_->dispatchCmd(DivCommand(DIV_CMD_LEGATO, ch, effectVal)); break;
      case 0x04: engine_->dispatchCmd(DivCommand(DIV_CMD_HINT_VIBRATO, ch, (effectVal >> 4) & 0x0f, effectVal & 0x0f)); break;
      case 0x07: engine_->dispatchCmd(DivCommand(DIV_CMD_HINT_TREMOLO, ch, (effectVal >> 4) & 0x0f, effectVal & 0x0f)); break;
      case 0x08: engine_->dispatchCmd(DivCommand(DIV_CMD_PANNING, ch, effectVal, 255 - effectVal)); break;
      case 0x0A: engine_->dispatchCmd(DivCommand(DIV_CMD_VOLUME, ch, effectVal)); break;
      case 0x10: engine_->dispatchCmd(DivCommand(DIV_CMD_WAVE, ch, effectVal)); break;
      case 0x11: engine_->dispatchCmd(DivCommand(DIV_CMD_FM_FB, ch, effectVal & 7)); break;
      case 0x12: engine_->dispatchCmd(DivCommand(DIV_CMD_FM_TL, ch, 0, effectVal & 0x7f)); break;
      case 0x17: engine_->dispatchCmd(DivCommand(DIV_CMD_SAMPLE_MODE, ch, effectVal ? 1 : 0)); break;
      case 0xEC: engine_->noteOff(ch); break;
      default: break;
    }
  }

  bool uploadInstrumentFUI(int instIndex, uintptr_t dataPtr, int byteLength) {
    if (!initialized_ || dataPtr == 0 || byteLength <= 0) return false;
    DivInstrument* ins = ensureInstrument(instIndex);
    if (!ins) return false;
    SafeReader reader(reinterpret_cast<const void*>(dataPtr), static_cast<size_t>(byteLength));
    return ins->readInsData(reader, DIV_ENGINE_VERSION, &engine_->song) == DIV_DATA_SUCCESS;
  }

  void setFMGlobal(int instIndex, int alg, int fb, int fms, int ams, bool is2Op) {
    if (!initialized_) return;
    DivInstrument* ins = ensureInstrument(instIndex);
    if (!ins) return;
    ins->type = is2Op ? DIV_INS_OPLL : DIV_INS_FM;
    ins->fm.alg = static_cast<unsigned char>(std::clamp(alg, 0, 7));
    ins->fm.fb = static_cast<unsigned char>(std::clamp(fb, 0, 7));
    ins->fm.fms = static_cast<unsigned char>(std::clamp(fms, 0, 7));
    ins->fm.ams = static_cast<unsigned char>(std::clamp(ams, 0, 3));
    ins->fm.ops = is2Op ? 2 : 4;
  }

  void setFMOperator(
      int instIndex, int opIdx,
      int tl, int ar, int dr, int d2r, int sl, int rr,
      int mult, int dt, int dt2, int rs, int am, int ssgEnv, int ksr, int ksl) {
    if (!initialized_) return;
    DivInstrument* ins = ensureInstrument(instIndex);
    if (!ins || opIdx < 0 || opIdx >= 4) return;
    auto& op = ins->fm.op[opIdx];
    op.tl = static_cast<unsigned char>(std::clamp(tl, 0, 127));
    op.ar = static_cast<unsigned char>(std::clamp(ar, 0, 31));
    op.dr = static_cast<unsigned char>(std::clamp(dr, 0, 31));
    op.d2r = static_cast<unsigned char>(std::clamp(d2r, 0, 31));
    op.sl = static_cast<unsigned char>(std::clamp(sl, 0, 15));
    op.rr = static_cast<unsigned char>(std::clamp(rr, 0, 15));
    op.mult = static_cast<unsigned char>(std::clamp(mult, 0, 15));
    op.dt = static_cast<unsigned char>(std::clamp(dt, 0, 7));
    op.dt2 = static_cast<unsigned char>(std::clamp(dt2, 0, 3));
    op.rs = static_cast<unsigned char>(std::clamp(rs, 0, 3));
    op.am = static_cast<unsigned char>(am ? 1 : 0);
    op.ssgEnv = static_cast<unsigned char>(std::clamp(ssgEnv, 0, 15));
    op.ksr = static_cast<unsigned char>(ksr ? 1 : 0);
    op.ksl = static_cast<unsigned char>(std::clamp(ksl, 0, 3));
  }

  bool uploadWavetable(int waveId, int width, int height, uintptr_t dataPtr) {
    if (!initialized_ || waveId < 0 || waveId >= 256 || dataPtr == 0) return false;
    int w = std::clamp(width, 1, 256);
    int h = std::clamp(height, 1, 255);
    while (static_cast<int>(engine_->song.wave.size()) <= waveId) {
      engine_->song.wave.push_back(new DivWavetable());
    }
    engine_->song.waveLen = static_cast<int>(engine_->song.wave.size());
    DivWavetable* wave = engine_->song.wave[static_cast<size_t>(waveId)];
    wave->len = w;
    wave->max = h;
    const int32_t* src = reinterpret_cast<const int32_t*>(dataPtr);
    for (int i = 0; i < w; ++i) {
      wave->data[i] = std::clamp(src[i], 0, h);
    }
    engine_->renderSamplesP();
    return true;
  }

  void clearSamples() {
    if (!initialized_) return;
    engine_->synchronized([this]() {
      engine_->song.clearSamples();
    });
  }

  bool uploadSample(int sampleId, int rate, int bitDepth, int loopStart, int loopEnd, uintptr_t pcmPtr, int numFrames) {
    if (!initialized_ || sampleId < 0 || sampleId >= 256 || pcmPtr == 0 || numFrames <= 0) return false;
    while (static_cast<int>(engine_->song.sample.size()) <= sampleId) {
      engine_->song.sample.push_back(new DivSample());
    }
    engine_->song.sampleLen = static_cast<int>(engine_->song.sample.size());
    DivSample* smp = engine_->song.sample[static_cast<size_t>(sampleId)];
    smp->depth = DIV_SAMPLE_DEPTH_16BIT;
    smp->centerRate = std::max(1000, rate);
    smp->legacyRate = smp->centerRate;
    smp->init(numFrames);
    if (smp->data16) {
      const int16_t* src = reinterpret_cast<const int16_t*>(pcmPtr);
      std::memcpy(smp->data16, src, static_cast<size_t>(numFrames) * sizeof(int16_t));
    }
    smp->loop = loopEnd > loopStart && loopStart >= 0;
    smp->loopStart = std::max(0, loopStart);
    smp->loopEnd = std::clamp(loopEnd, 0, numFrames);
    engine_->renderSamplesP(sampleId);
    return true;
  }

  void clearAllMacros() {
    if (!initialized_) return;
    for (DivInstrument* ins : engine_->song.ins) {
      if (!ins) continue;
      ins->std.volMacro.len = 0;
      ins->std.arpMacro.len = 0;
      ins->std.dutyMacro.len = 0;
      ins->std.waveMacro.len = 0;
      ins->std.pitchMacro.len = 0;
      ins->std.panLMacro.len = 0;
      ins->std.phaseResetMacro.len = 0;
      ins->std.ex1Macro.len = 0;
      ins->std.ex2Macro.len = 0;
      ins->std.ex3Macro.len = 0;
    }
  }

  void setMacro(
      int instIndex, int opIndex, int macroType,
      int speed, int loopPos, int relPos, int mode,
      uintptr_t valsPtr, int len) {
    if (!initialized_ || valsPtr == 0) return;
    DivInstrument* ins = ensureInstrument(instIndex);
    if (!ins) return;
    int safeLen = std::clamp(len, 0, 256);
    const int32_t* vals = reinterpret_cast<const int32_t*>(valsPtr);
    DivInstrumentMacro* macro = resolveMacro(ins, opIndex, macroType);
    if (!macro) return;
    macro->len = static_cast<unsigned char>(safeLen);
    macro->speed = static_cast<unsigned char>(std::clamp(speed, 1, 255));
    macro->loop = (loopPos >= 0 && loopPos < safeLen) ? static_cast<unsigned char>(loopPos) : 255;
    macro->rel = (relPos >= 0 && relPos < safeLen) ? static_cast<unsigned char>(relPos) : 255;
    macro->mode = static_cast<unsigned char>(mode);
    for (int i = 0; i < safeLen; ++i) {
      macro->val[i] = vals[i];
    }
  }

  void setSIDParams(int instIndex, int cutoff, int res, int filterModeMask, int waveMask, int pw, bool ringMod, bool hardSync) {
    if (!initialized_) return;
    DivInstrument* ins = ensureInstrument(instIndex);
    if (!ins) return;
    ins->type = DIV_INS_C64;
    ins->c64.cut = std::clamp(cutoff, 0, 2047);
    ins->c64.res = static_cast<unsigned char>(std::clamp(res, 0, 15));
    ins->c64.lp = (filterModeMask & 1) != 0;
    ins->c64.bp = (filterModeMask & 2) != 0;
    ins->c64.hp = (filterModeMask & 4) != 0;
    ins->c64.triOn = (waveMask & 1) != 0;
    ins->c64.sawOn = (waveMask & 2) != 0;
    ins->c64.pulseOn = (waveMask & 4) != 0;
    ins->c64.noiseOn = (waveMask & 8) != 0;
    ins->c64.duty = std::clamp(pw, 0, 4095);
    ins->c64.ringMod = static_cast<unsigned char>(ringMod ? 1 : 0);
    ins->c64.oscSync = static_cast<unsigned char>(hardSync ? 1 : 0);
  }

  void setPSGParams(int instIndex, int duty, int lfsrMode, int noiseFreq) {
    if (!initialized_) return;
    DivInstrument* ins = ensureInstrument(instIndex);
    if (!ins) return;
    ins->std.dutyMacro.len = 1;
    ins->std.dutyMacro.val[0] = duty;
    ins->std.ex1Macro.len = 1;
    ins->std.ex1Macro.val[0] = lfsrMode;
    ins->std.ex2Macro.len = 1;
    ins->std.ex2Macro.val[0] = noiseFreq;
  }

  int render(uintptr_t outLPtr, uintptr_t outRPtr, int frames) {
    if (!initialized_ || outLPtr == 0 || outRPtr == 0 || frames <= 0) return 0;
    float* outL = reinterpret_cast<float*>(outLPtr);
    float* outR = reinterpret_cast<float*>(outRPtr);
    float* outs[2] = { outL, outR };
    engine_->nextBuf(nullptr, outs, 0, 2, static_cast<unsigned int>(frames));
    return frames;
  }

  int getChannelScope(int channel, uintptr_t outPtr, int frames) {
    if (!initialized_ || outPtr == 0 || frames <= 0) return 0;
    float* out = reinterpret_cast<float*>(outPtr);
    if (channel < 0 || channel >= engine_->song.chans || channelMutes_[static_cast<size_t>(channel)]) {
      std::memset(out, 0, static_cast<size_t>(frames) * sizeof(float));
      return 0;
    }

    DivDispatchOscBuffer* oscBuf = engine_->getOscBuffer(channel);
    if (!oscBuf || oscBuf->needle == 0) {
      std::memset(out, 0, static_cast<size_t>(frames) * sizeof(float));
      return 0;
    }

    // needle is 16.16 fixed point into 65536-sample ring buffer; -1 holds previous sample
    const unsigned short needlePos = static_cast<unsigned short>(oscBuf->needle >> 16);
    short lastSample = 0;

    // Warm up lastSample from slightly earlier in ring if starting inside a hold run
    for (int w = 64; w > 0; --w) {
      unsigned short idx = static_cast<unsigned short>(needlePos - frames - w);
      short raw = oscBuf->data[idx];
      if (raw != -1) {
        lastSample = raw;
      }
    }

    int nonZero = 0;
    for (int i = 0; i < frames; ++i) {
      unsigned short idx = static_cast<unsigned short>(needlePos - frames + i);
      short raw = oscBuf->data[idx];
      if (raw != -1) {
        lastSample = (raw == static_cast<short>(0xfffe)) ? -1 : raw;
      }
      float f = static_cast<float>(lastSample) / 32768.0f;
      if (f != 0.0f) ++nonZero;
      out[i] = f;
    }
    return nonZero > 0 ? frames : 0;
  }

  int getTotalChannelCount() const {
    return initialized_ ? engine_->getTotalChannelCount() : 0;
  }

  uintptr_t allocate(int bytes) {
    return reinterpret_cast<uintptr_t>(std::calloc(1, static_cast<size_t>(std::max(1, bytes))));
  }

  void deallocate(uintptr_t ptr) {
    if (ptr != 0) std::free(reinterpret_cast<void*>(ptr));
  }

private:
  DivSystem resolveSystemId(int rawId) {
    if (rawId <= 0) return DIV_SYSTEM_YM2612;
    DivSystem mapped = DivEngine::systemFromFileFur(static_cast<unsigned short>(rawId));
    if (mapped != DIV_SYSTEM_NULL) return mapped;
    if (rawId < DIV_SYSTEM_MAX) {
      DivSystem direct = static_cast<DivSystem>(rawId);
      if (DivEngine::getSystemDef(direct) != nullptr) return direct;
    }
    return DIV_SYSTEM_YM2612;
  }

  void applyChannelMutesToEngine() {
    if (!initialized_) return;
    int chCount = std::min(engine_->song.chans, static_cast<int>(DIV_MAX_CHANS));
    for (int ch = 0; ch < chCount; ++ch) {
      engine_->muteChannel(ch, channelMutes_[static_cast<size_t>(ch)]);
    }
  }

  void applyAllSystems() {
    if (!initialized_) return;
    if (slots_.empty()) {
      ChipSlotState def;
      slots_.push_back(def);
    }

    bool wasPlaying = engine_->isPlaying();
    if (wasPlaying) engine_->stop();

    engine_->quitDispatch();
    const int count = std::min(static_cast<int>(slots_.size()), DIV_MAX_CHIPS);
    engine_->song.systemLen = static_cast<unsigned char>(count);
    for (int i = 0; i < count; ++i) {
      DivSystem sys = resolveSystemId(slots_[static_cast<size_t>(i)].sysId);
      engine_->song.system[i] = sys;
      engine_->song.systemChans[i] = static_cast<unsigned short>(std::max(1, engine_->getChannelCount(sys)));
      engine_->song.systemVol[i] = slots_[static_cast<size_t>(i)].mute ? 0.0f : slots_[static_cast<size_t>(i)].vol;
      engine_->song.systemPan[i] = slots_[static_cast<size_t>(i)].pan;
      engine_->song.systemPanFR[i] = 0.0f;
      engine_->song.systemFlags[i].clear();
    }
    engine_->song.tuning = slots_[0].tuningHz > 100.0f ? slots_[0].tuningHz : 440.0f;
    engine_->song.initDefaultSystemChans();
    engine_->song.recalcChans();
    engine_->changeSongP(0);
    engine_->initDispatch();
    engine_->renderSamplesP();
    engine_->syncReset();
    applyChannelMutesToEngine();
  }

  DivInstrument* ensureInstrument(int instIndex) {
    if (instIndex < 0 || instIndex >= 256) return nullptr;
    while (static_cast<int>(engine_->song.ins.size()) <= instIndex) {
      engine_->song.ins.push_back(new DivInstrument());
    }
    engine_->song.insLen = static_cast<int>(engine_->song.ins.size());
    return engine_->song.ins[static_cast<size_t>(instIndex)];
  }

  DivInstrumentMacro* resolveMacro(DivInstrument* ins, int opIndex, int macroType) {
    if (!ins) return nullptr;
    if (opIndex >= 0 && opIndex < 4) {
      auto& opm = ins->std.opMacros[opIndex];
      switch (macroType) {
        case 10: return &opm.tlMacro;
        case 11: return &opm.arMacro;
        case 12: return &opm.drMacro;
        case 13: return &opm.multMacro;
        case 14: return &opm.rrMacro;
        default: return &opm.tlMacro;
      }
    }
    switch (macroType) {
      case 0: return &ins->std.volMacro;
      case 1: return &ins->std.arpMacro;
      case 2: return &ins->std.dutyMacro;
      case 3: return &ins->std.waveMacro;
      case 4: return &ins->std.pitchMacro;
      case 5: return &ins->std.panLMacro;
      case 6: return &ins->std.phaseResetMacro;
      case 7: return &ins->std.ex1Macro;
      case 8: return &ins->std.ex2Macro;
      case 9: return &ins->std.ex3Macro;
      default: return &ins->std.volMacro;
    }
  }

  std::unique_ptr<DivEngine> engine_;
  bool initialized_ = false;
  bool hasSongLoaded_ = false;
  double sampleRate_ = 44100.0;
  int bufferFrames_ = 1024;
  short baseVirtualTempoN_ = 150;
  short baseVirtualTempoD_ = 150;
  double tempoScale_ = 1.0;
  std::vector<ChipSlotState> slots_;
  std::vector<bool> channelMutes_;
};

} // namespace aria

EMSCRIPTEN_BINDINGS(aria_furnace_bridge) {
  class_<aria::AriaFurnaceEngine>("AriaFurnaceEngine")
    .constructor<>()
    .function("init", &aria::AriaFurnaceEngine::init)
    .function("setSampleRate", &aria::AriaFurnaceEngine::setSampleRate)
    .function("reset", &aria::AriaFurnaceEngine::reset)
    .function("loadSong", &aria::AriaFurnaceEngine::loadSong)
    .function("loadSongWithHint", &aria::AriaFurnaceEngine::loadSongWithHint)
    .function("play", &aria::AriaFurnaceEngine::play)
    .function("stop", &aria::AriaFurnaceEngine::stop)
    .function("setTempoScale", &aria::AriaFurnaceEngine::setTempoScale)
    .function("seekToRatio", &aria::AriaFurnaceEngine::seekToRatio)
    .function("getPlaybackProgress", &aria::AriaFurnaceEngine::getPlaybackProgress)
    .function("getSongMetadata", &aria::AriaFurnaceEngine::getSongMetadata)
    .function("getSongPatternsJson", &aria::AriaFurnaceEngine::getSongPatternsJson)
    .function("getChannelNoteStates", &aria::AriaFurnaceEngine::getChannelNoteStates)
    .function("setChannelMute", &aria::AriaFurnaceEngine::setChannelMute)
    .function("syncChannelMutes", &aria::AriaFurnaceEngine::syncChannelMutes)
    .function("clearSystems", &aria::AriaFurnaceEngine::clearSystems)
    .function("addSystem", &aria::AriaFurnaceEngine::addSystem)
    .function("removeSystem", &aria::AriaFurnaceEngine::removeSystem)
    .function("setCore", &aria::AriaFurnaceEngine::setCore)
    .function("setClock", &aria::AriaFurnaceEngine::setClock)
    .function("setTuning", &aria::AriaFurnaceEngine::setTuning)
    .function("setChipMix", &aria::AriaFurnaceEngine::setChipMix)
    .function("noteOn", &aria::AriaFurnaceEngine::noteOn)
    .function("noteOff", &aria::AriaFurnaceEngine::noteOff)
    .function("setEffect", &aria::AriaFurnaceEngine::setEffect)
    .function("uploadInstrumentFUI", &aria::AriaFurnaceEngine::uploadInstrumentFUI)
    .function("setFMGlobal", &aria::AriaFurnaceEngine::setFMGlobal)
    .function("setFMOperator", &aria::AriaFurnaceEngine::setFMOperator)
    .function("uploadWavetable", &aria::AriaFurnaceEngine::uploadWavetable)
    .function("clearSamples", &aria::AriaFurnaceEngine::clearSamples)
    .function("uploadSample", &aria::AriaFurnaceEngine::uploadSample)
    .function("clearAllMacros", &aria::AriaFurnaceEngine::clearAllMacros)
    .function("setMacro", &aria::AriaFurnaceEngine::setMacro)
    .function("setSIDParams", &aria::AriaFurnaceEngine::setSIDParams)
    .function("setPSGParams", &aria::AriaFurnaceEngine::setPSGParams)
    .function("render", &aria::AriaFurnaceEngine::render)
    .function("getChannelScope", &aria::AriaFurnaceEngine::getChannelScope)
    .function("getTotalChannelCount", &aria::AriaFurnaceEngine::getTotalChannelCount)
    .function("allocate", &aria::AriaFurnaceEngine::allocate)
    .function("deallocate", &aria::AriaFurnaceEngine::deallocate);
}
