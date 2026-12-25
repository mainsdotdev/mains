import AVFoundation
import Foundation
import Speech

// One process per dictation. Apple's DictationTranscriber is Swift-only, and a
// separate process releases the microphone even if capture or the app crashes.
//
//   dictation-helper --locales                     prints the supported language tags
//   dictation-helper --locale <tag> [term ...]     dictates, preferring the given terms
//
// stdin:  "stop" keeps the final words; closing stdin discards the dictation.
// stdout: one JSON object per line (HelperMessage in dictation.service.ts).

enum Failure: String, Error {
    case microphoneDenied, languageUnavailable, modelUnavailable, audioUnavailable, recognitionUnavailable
}

enum Output {
    private static let lock = NSLock()

    static func send(_ message: [String: any Sendable]) {
        guard var line = try? JSONSerialization.data(withJSONObject: message) else { return }
        line.append(0x0A)
        lock.withLock { try? FileHandle.standardOutput.write(contentsOf: line) }
    }
}

@main
struct DictationHelper {
    static func main() async {
        let arguments = CommandLine.arguments
        if arguments.contains("--locales") {
            let tags = await DictationTranscriber.supportedLocales.map { $0.identifier(.bcp47) }
            Output.send(["type": "locales", "locales": tags.sorted()])
            return
        }
        guard arguments.count >= 3, arguments[1] == "--locale" else { exit(64) }

        let session = DictationSession()
        // A blocking read needs its own thread. End of input means the app is gone.
        Thread.detachNewThread {
            while let command = readLine() {
                if command == "stop" { Task { await session.stop() } }
            }
            exit(0)
        }
        do {
            let text = try await session.run(language: arguments[2], terms: Array(arguments.dropFirst(3)))
            Output.send(["type": "done", "text": text])
        } catch {
            let detail = error as NSError
            FileHandle.standardError.write(Data("\(detail.domain) (\(detail.code))\n".utf8))
            Output.send(["type": "error", "code": ((error as? Failure) ?? session.fallback).rawValue])
            exit(1)
        }
    }
}

@MainActor
final class DictationSession {
    /// What an unexpected framework error means at the current step.
    private(set) var fallback = Failure.modelUnavailable
    private var capture: AudioCapture?
    private var analyzer: SpeechAnalyzer?
    private var captureFailed = false

    func run(language: String, terms: [String]) async throws -> String {
        // Apple maps regions without their own model (English in Turkey) to a supported one.
        guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: Locale(identifier: language)) else {
            throw Failure.languageUnavailable
        }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .denied, .restricted: throw Failure.microphoneDenied
        default: break
        }

        let transcriber = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            let report: @Sendable (Double) -> Void = { fraction in
                Output.send(["type": "downloading", "language": locale.identifier(.bcp47), "progress": fraction])
            }
            report(0)
            let observation = request.progress.observe(\.fractionCompleted) { progress, _ in report(progress.fractionCompleted) }
            defer { observation.invalidate() }
            try await request.downloadAndInstall()
        }

        let input = AsyncStream.makeStream(of: AnalyzerInput.self, bufferingPolicy: .bufferingOldest(256))
        let capture = AudioCapture(input: input.continuation)
        fallback = .audioUnavailable
        let source = try capture.prepare()

        fallback = .modelUnavailable
        guard let preferred = await SpeechAnalyzer.bestAvailableAudioFormat(
            compatibleWith: [transcriber], considering: source
        ) else { throw Failure.modelUnavailable }
        guard let converter = AVAudioConverter(from: source, to: preferred) else { throw Failure.audioUnavailable }
        // Interfaces with many inputs have no standard downmix; the first one is the microphone.
        if source.channelCount > 2 { converter.channelMap = [0] }

        let analyzer = SpeechAnalyzer(modules: [transcriber])
        self.analyzer = analyzer
        let context = AnalysisContext()
        context.contextualStrings[.general] = terms
        try await analyzer.setContext(context)
        try await analyzer.prepareToAnalyze(in: preferred)
        try await analyzer.start(inputSequence: input.stream)

        fallback = .audioUnavailable
        try capture.start(converter: converter) { [weak self] in
            Task { await self?.interrupt() }
        }
        self.capture = capture
        Output.send(["type": "listening"])

        fallback = .recognitionUnavailable
        var finalized = ""
        for try await result in transcriber.results {
            let text = String(result.text.characters)
            if result.isFinal { finalized += text }
            Output.send(["type": "transcript", "text": result.isFinal ? finalized : finalized + text])
        }
        if captureFailed { throw Failure.audioUnavailable }
        return finalized
    }

    func stop() async {
        guard let capture, let analyzer else { return }
        self.capture = nil
        capture.stop()
        do { try await analyzer.finalizeAndFinishThroughEndOfInput() }
        catch { await analyzer.cancelAndFinishNow() }
    }

    /// The input device changed or disappeared. Keep the words heard so far.
    private func interrupt() async {
        guard capture != nil else { return }
        captureFailed = true
        await stop()
    }
}

/// Converts the default input device's audio to the model's format.
final class AudioCapture {
    private let engine = AVAudioEngine()
    private let input: AsyncStream<AnalyzerInput>.Continuation
    private var configurationChange: (any NSObjectProtocol)?

    init(input: AsyncStream<AnalyzerInput>.Continuation) { self.input = input }

    func prepare() throws -> AVAudioFormat {
        let format = engine.inputNode.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0 else { throw Failure.audioUnavailable }
        return format
    }

    func start(converter: AVAudioConverter, onFailure: @escaping @Sendable () -> Void) throws {
        let node = engine.inputNode
        guard node.outputFormat(forBus: 0) == converter.inputFormat else { throw Failure.audioUnavailable }
        node.installTap(onBus: 0, bufferSize: 2048, format: nil,
                        block: Self.makeTap(converter: converter, input: input, onFailure: onFailure))
        configurationChange = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
        ) { _ in onFailure() }
        try engine.start()
    }

    func stop() {
        if let configurationChange { NotificationCenter.default.removeObserver(configurationChange) }
        configurationChange = nil
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        input.finish()
    }

    private static func makeTap(
        converter: AVAudioConverter, input: AsyncStream<AnalyzerInput>.Continuation,
        onFailure: @escaping @Sendable () -> Void
    ) -> AVAudioNodeTapBlock {
        let format = converter.outputFormat
        var lastLevel: TimeInterval = 0
        var failed = false
        return { buffer, _ in
            guard !failed, buffer.frameLength > 0 else { return }
            let capacity = AVAudioFrameCount(
                (Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate).rounded(.up)) + 32
            guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
            var consumed = false
            let status = converter.convert(to: converted, error: nil) { _, status in
                status.pointee = consumed ? .noDataNow : .haveData
                defer { consumed = true }
                return consumed ? nil : buffer
            }
            var dropped = false
            if status != .error, converted.frameLength > 0,
               case .dropped = input.yield(AnalyzerInput(buffer: converted)) { dropped = true }
            if status == .error || dropped {
                failed = true
                onFailure()
                return
            }

            let now = ProcessInfo.processInfo.systemUptime
            if now - lastLevel >= 0.06, let samples = buffer.floatChannelData?[0] {
                lastLevel = now
                Output.send(["type": "level", "level": level(of: samples, count: Int(buffer.frameLength), stride: buffer.stride)])
            }
        }
    }

    /// 0 for silence, 1 for loud speech.
    private static func level(of samples: UnsafePointer<Float>, count: Int, stride: Int) -> Double {
        var squares: Float = 0
        for index in 0..<count { squares += samples[index * stride] * samples[index * stride] }
        let decibels = 20 * log10(max((squares / Float(count)).squareRoot(), 0.0001))
        return Double(max(0, min(1, (decibels + 54) / 42)))
    }
}
