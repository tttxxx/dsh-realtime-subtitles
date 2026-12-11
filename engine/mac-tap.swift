// mac-tap.swift — capture ALL system output audio via CoreAudio Process Tap.
//
// Why this route:
//   * ScreenCaptureKit needs the host app to hold the TCC "Screen & System Audio
//     Recording" grant and it also captures video. A Process Tap captures the
//     mixed system output only.
//   * muteBehavior = CATapUnmuted => the tapped processes keep sending audio to
//     the real hardware, so the user still hears everything normally.
//
// Pipeline:
//   CATapDescription(stereoGlobalTapButExcludeProcesses: [])
//     -> AudioHardwareCreateProcessTap        (tap object)
//     -> AudioHardwareCreateAggregateDevice   (private virtual INPUT device
//                                               holding the tap)
//     -> AudioDeviceCreateIOProcID + Start     (read the tap as an input stream)
//     -> stdout: mono Float32 frames @ source rate
//
// stderr carries human readable status; stdout carries a 12 byte binary header
// followed by raw float32 PCM:
//
//   offset 0..3   magic  "RSTP"
//   offset 4..7   uint32 little endian source sample rate
//   offset 8..11  uint32 little endian channel count (always 1, mono downmix)
//
// The header lets the Python side discover the real source rate (the aggregate
// device is pinned to 48 kHz by CoreAudio) and resample to 16 kHz itself.

import Foundation
import CoreAudio
import AudioToolbox

// ---------------------------------------------------------------- state

final class TapState {
    static let shared = TapState()

    private let lock = NSLock()
    private var pending: [Float] = []
    private var running = true

    var isFloat = true
    var bytesPerSample: Int = 4
    var isInterleaved = true
    var channels: UInt32 = 2
    var sourceRate: Double = 48_000

    func append(_ samples: [Float]) {
        lock.lock()
        pending.append(contentsOf: samples)
        lock.unlock()
    }

    func drain() -> [Float] {
        lock.lock()
        defer { lock.unlock() }
        let out = pending
        pending.removeAll(keepingCapacity: true)
        return out
    }

    func stop() {
        lock.lock()
        running = false
        lock.unlock()
    }

    var shouldRun: Bool {
        lock.lock()
        defer { lock.unlock() }
        return running
    }
}

func log(_ message: String) {
    FileHandle.standardError.write(("mac-tap: " + message + "\n").data(using: .utf8)!)
}

// ---------------------------------------------------------------- tap

func makeGlobalTap() -> (AudioObjectID, String)? {
    let description = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
    description.name = "RealtimeSubtitlesTap"
    description.muteBehavior = .unmuted

    var tapID: AudioObjectID = 0
    let status = AudioHardwareCreateProcessTap(description, &tapID)
    guard status == noErr else {
        log("AudioHardwareCreateProcessTap failed: \(status) (0x\(String(format: "%x", status)))")
        return nil
    }

    var tapUID: CFString?
    var size = UInt32(MemoryLayout<CFString?>.size)
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioTapPropertyUID,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    let uidStatus = AudioObjectGetPropertyData(
        tapID,
        &address,
        0,
        nil,
        &size,
        &tapUID
    )
    guard uidStatus == noErr, let uid = tapUID as String? else {
        log("tap UID lookup failed: \(uidStatus)")
        AudioHardwareDestroyProcessTap(tapID)
        return nil
    }
    log("tap created id=\(tapID) uid=\(uid)")
    return (tapID, uid)
}

func makeAggregateDevice(tapUID: String) -> AudioObjectID? {
    let description: [String: Any] = [
        kAudioAggregateDeviceNameKey: "RealtimeSubtitlesTapDevice",
        kAudioAggregateDeviceUIDKey: "com.dsh.realtimesubtitles.tapdevice",
        kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: tapUID]],
        kAudioAggregateDeviceIsPrivateKey: true,
    ]
    var aggregateID: AudioObjectID = 0
    let status = AudioHardwareCreateAggregateDevice(description as CFDictionary, &aggregateID)
    guard status == noErr else {
        log("AudioHardwareCreateAggregateDevice failed: \(status) (0x\(String(format: "%x", status)))")
        return nil
    }
    log("aggregate device created id=\(aggregateID)")
    return aggregateID
}

func streamFormat(_ device: AudioObjectID) -> AudioStreamBasicDescription? {
    var asbd = AudioStreamBasicDescription()
    var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyStreamFormat,
        mScope: kAudioDevicePropertyScopeInput,
        mElement: kAudioObjectPropertyElementMain
    )
    let status = AudioObjectGetPropertyData(
        device,
        &address,
        0,
        nil,
        &size,
        &asbd
    )
    guard status == noErr else {
        log("stream format query failed: \(status)")
        return nil
    }
    return asbd
}

// ---------------------------------------------------------------- io

let ioProc: AudioDeviceIOProc = { _, _, inInputData, _, _, _, _ in
    let state = TapState.shared
    let buffers = UnsafeMutableAudioBufferListPointer(
        UnsafeMutablePointer(mutating: inInputData)
    )
    let channels = state.channels
    var mono: [Float] = []

    if state.isInterleaved {
        for buffer in buffers {
            let byteCount = Int(buffer.mDataByteSize)
            guard byteCount > 0, let base = buffer.mData else { continue }
            let frames = byteCount / (state.bytesPerSample * Int(channels))
            guard frames > 0 else { continue }
            if state.isFloat {
                let samples = base.assumingMemoryBound(to: Float.self)
                for frame in 0..<frames {
                    var sum: Float = 0
                    for channel in 0..<Int(channels) {
                        sum += samples[frame * Int(channels) + channel]
                    }
                    mono.append(sum / Float(channels))
                }
            } else {
                let samples = base.assumingMemoryBound(to: Int16.self)
                for frame in 0..<frames {
                    var sum: Float = 0
                    for channel in 0..<Int(channels) {
                        sum += Float(samples[frame * Int(channels) + channel]) / 32768.0
                    }
                    mono.append(sum / Float(channels))
                }
            }
        }
    } else {
        // Non-interleaved: one buffer per channel.
        var perChannel: [[Float]] = []
        for buffer in buffers {
            let byteCount = Int(buffer.mDataByteSize)
            guard byteCount > 0, let base = buffer.mData else { perChannel.append([]); continue }
            let count = byteCount / state.bytesPerSample
            var channelSamples: [Float] = []
            channelSamples.reserveCapacity(count)
            if state.isFloat {
                let samples = base.assumingMemoryBound(to: Float.self)
                for index in 0..<count { channelSamples.append(samples[index]) }
            } else {
                let samples = base.assumingMemoryBound(to: Int16.self)
                for index in 0..<count { channelSamples.append(Float(samples[index]) / 32768.0) }
            }
            perChannel.append(channelSamples)
        }
        let frameCount = perChannel.map { $0.count }.min() ?? 0
        for frame in 0..<frameCount {
            var sum: Float = 0
            for channel in perChannel { sum += channel[frame] }
            mono.append(perChannel.isEmpty ? 0 : sum / Float(perChannel.count))
        }
    }

    if !mono.isEmpty { state.append(mono) }
    return noErr
}

// ---------------------------------------------------------------- main

func main() -> Int {
    guard let (tapID, tapUID) = makeGlobalTap() else { return 1 }
    guard let aggregateID = makeAggregateDevice(tapUID: tapUID) else {
        AudioHardwareDestroyProcessTap(tapID)
        return 1
    }
    guard let asbd = streamFormat(aggregateID) else {
        AudioHardwareDestroyAggregateDevice(aggregateID)
        AudioHardwareDestroyProcessTap(tapID)
        return 1
    }

    let state = TapState.shared
    state.sourceRate = asbd.mSampleRate
    state.channels = max(1, asbd.mChannelsPerFrame)
    state.isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
    state.bytesPerSample = state.isFloat ? 4 : 2
    state.isInterleaved = (asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) == 0
    log("format: rate=\(asbd.mSampleRate) ch=\(asbd.mChannelsPerFrame) float=\(state.isFloat) interleaved=\(state.isInterleaved) bytesPerFrame=\(state.bytesPerSample)")

    // Emit the binary header before any PCM so the reader can size itself.
    var header = Data("RSTP".utf8)
    var rateLE = UInt32(asbd.mSampleRate).littleEndian
    var channelsLE = UInt32(1).littleEndian // PCM below is always mono (downmixed in ioProc)
    withUnsafeBytes(of: &rateLE) { header.append(contentsOf: $0) }
    withUnsafeBytes(of: &channelsLE) { header.append(contentsOf: $0) }
    FileHandle.standardOutput.write(header)

    var ioProcID: AudioDeviceIOProcID?
    var createStatus = AudioDeviceCreateIOProcID(aggregateID, ioProc, nil, &ioProcID)
    guard createStatus == noErr, let procID = ioProcID else {
        log("AudioDeviceCreateIOProcID failed: \(createStatus)")
        AudioHardwareDestroyAggregateDevice(aggregateID)
        AudioHardwareDestroyProcessTap(tapID)
        return 1
    }

    let startStatus = AudioDeviceStart(aggregateID, procID)
    if startStatus != noErr {
        log("AudioDeviceStart failed: \(startStatus)")
        AudioDeviceStop(aggregateID, procID)
        AudioDeviceDestroyIOProcID(aggregateID, procID)
        AudioHardwareDestroyAggregateDevice(aggregateID)
        AudioHardwareDestroyProcessTap(tapID)
        return 1
    }
    log("capturing (muteBehavior=unmuted: system audio keeps playing)")

    // Writer thread: drain mono frames to stdout as raw float32.
    let writer = Thread {
        var carry: [Float] = []
        while TapState.shared.shouldRun {
            var chunk = TapState.shared.drain()
            if chunk.isEmpty {
                usleep(10_000)
                continue
            }
            carry.append(contentsOf: chunk)
            let frames = carry.count
            if frames > 0 {
                let data = carry.withUnsafeBufferPointer { buffer -> Data in
                    Data(bytes: buffer.baseAddress!, count: frames * MemoryLayout<Float>.size)
                }
                carry.removeAll(keepingCapacity: true)
                FileHandle.standardOutput.write(data)
            }
        }
        TapState.shared.drain()
    }
    writer.start()

    // Wait for Ctrl-C.
    signal(SIGINT) { _ in TapState.shared.stop() }
    signal(SIGTERM) { _ in TapState.shared.stop() }
    while TapState.shared.shouldRun {
        usleep(50_000)
    }

    AudioDeviceStop(aggregateID, procID)
    AudioDeviceDestroyIOProcID(aggregateID, procID)
    AudioHardwareDestroyAggregateDevice(aggregateID)
    AudioHardwareDestroyProcessTap(tapID)
    log("stopped")
    return 0
}

exit(Int32(main()))
