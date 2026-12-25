import Foundation

public struct ConversationShare: Decodable, Sendable {
    public enum State: String, Decodable, Sendable { case preview, pending, active, revoking }
    public enum PreviewTheme: String, Decodable, CaseIterable, Sendable { case aura, midnight, daybreak }

    public struct LinkPreview: Decodable, Sendable {
        public let theme: PreviewTheme
        public let title: String?
    }

    public struct FileOption: Decodable, Sendable, Identifiable {
        public enum Format: String, Decodable, Sendable { case markdown, text, pdf, image }
        public let artifactId: Int
        public let version: String
        public let name: String
        public let byteSize: Int
        public let format: Format
        public var id: Int { artifactId }

        fileprivate var hasValidSize: Bool {
            switch format {
            case .markdown, .text: (0...262_144).contains(byteSize)
            case .pdf, .image: (1...26_214_400).contains(byteSize)
            }
        }

        fileprivate var selection: JSONValue {
            .object(["artifactId": .number(Double(artifactId)), "version": .string(version)])
        }
    }

    public struct Snapshot: Decodable, Sendable {
        public struct Message: Decodable, Sendable {
            public enum Role: String, Decodable, Sendable { case user, assistant }
            public let role: Role
            public let text: String
        }
        public let version: Int
        public let title: String
        public let messages: [Message]
    }

    public let state: State
    public let id: String
    public let revision: String?
    public let conversation: Snapshot?
    public let availableFiles: [FileOption]?
    public let linkPreview: LinkPreview?
    public let url: URL?
    private let expiresAt: Int64?

    public var expiration: Date? { expiresAt.map { Date(timeIntervalSince1970: Double($0) / 1000) } }

    public func shareURL(theme: PreviewTheme) -> URL? {
        guard let url, linkPreview != nil, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
        parts.queryItems = [URLQueryItem(name: "theme", value: theme.rawValue)]
        return parts.url
    }

    func validate() throws {
        guard UUID(uuidString: id) != nil, (linkPreview?.title?.unicodeScalars.count ?? 0) <= 240 else {
            throw MainsError.invalidReply
        }
        switch state {
        case .preview:
            guard let revision, revision.utf8.count == 64, let conversation,
                  conversation.version == 1, !conversation.messages.isEmpty, conversation.messages.count <= 500 else {
                throw MainsError.invalidReply
            }
            if let availableFiles {
                guard availableFiles.count <= 100, Set(availableFiles.map(\.id)).count == availableFiles.count,
                      availableFiles.allSatisfy({ file in
                          file.artifactId != 0 && file.version.utf8.count == 64 &&
                          !file.name.isEmpty && file.name.utf16.count <= 255 &&
                          file.hasValidSize
                      }) else { throw MainsError.invalidReply }
            }
        case .pending:
            guard revision?.utf8.count == 64 else { throw MainsError.invalidReply }
        case .active:
            guard let url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  let host = parts.host,
                  parts.scheme == "https" || (parts.scheme == "http" && ["localhost", "127.0.0.1", "[::1]", "::1"].contains(host)),
                  parts.user == nil, parts.password == nil, parts.query == nil,
                  parts.path == "/s/\(id)", parts.fragment?.utf8.count == 43, expiration != nil else {
                throw MainsError.invalidReply
            }
        case .revoking:
            break
        }
    }
}

struct PendingConversationShareChange: Sendable {
    let owner: Int
    let runID: String
    let shareID: String
    let revision: String?
    let files: [ConversationShare.FileOption]
    var previewTheme: ConversationShare.PreviewTheme? = nil
    let commandID = UUID().uuidString
    var sending = true

    var channel: String { revision == nil ? "runs:revokeShare" : "runs:createShare" }
    var payload: JSONValue {
        var body: [String: JSONValue] = ["runId": .string(runID), "id": .string(shareID)]
        if let revision {
            body["revision"] = .string(revision)
            if !files.isEmpty { body["files"] = .array(files.map(\.selection)) }
            if let previewTheme { body["previewTheme"] = .string(previewTheme.rawValue) }
        }
        return .object(body)
    }

    func validate(_ result: JSONValue) throws {
        if revision != nil {
            guard result["id"].string == shareID else { throw MainsError.invalidReply }
        } else {
            guard result == .null else { throw MainsError.invalidReply }
        }
    }
}
