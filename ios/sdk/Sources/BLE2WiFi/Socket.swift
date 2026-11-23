import Foundation
#if DEBUG
import Network
#endif

public enum BLE2WiFiConfiguration {
    public static let configurationRequiredNotification = Notification.Name("BLE2WiFiConfigurationRequired")
    private static let lock = NSLock()
    private static var request: URLRequest?

    public static func configure(url: URL, bearerToken: String? = nil, allowInsecure: Bool = false) throws {
        let scheme = url.scheme?.lowercased()
        guard url.host != nil, url.user == nil, url.password == nil, url.fragment == nil,
              scheme == "wss" || (allowInsecure && scheme == "ws") else {
            throw BLE2WiFiError("Expected a wss endpoint (ws requires allowInsecure)")
        }
        var configured = URLRequest(url: url)
        if let bearerToken = bearerToken {
            configured.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "Authorization")
        }
        lock.lock()
        defer { lock.unlock() }
        request = configured
    }

    static func currentRequest() -> URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return request
    }
}

@objc(BLE2WiFiBridge)
public final class ObjectiveCBridge: NSObject {
    @objc(configureWithURL:bearerToken:allowInsecure:error:)
    public static func configure(url: URL, bearerToken: String?, allowInsecure: Bool) throws {
        try BLE2WiFiConfiguration.configure(url: url, bearerToken: bearerToken, allowInsecure: allowInsecure)
    }
}

public struct BLE2WiFiError: LocalizedError {
    public let message: String
    public var errorDescription: String? { message }

    init(_ message: String) { self.message = message }
}

typealias Frame = [String: Any]

private final class BridgeSessionDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class BridgeSocket {
    typealias Completion = (Result<Frame, Error>) -> Void
    private let queue: DispatchQueue
    private let session: URLSession
    private let task: URLSessionWebSocketTask
    private var pending: [String: (Completion, DispatchWorkItem)] = [:]
    private var closed = false
    private var ready = false
    private let onEvent: (Frame) -> Void
    private let onClose: (Error) -> Void
    #if DEBUG
    private let endpoint: String
    private let startedAt = Date()
    #endif

    init(request: URLRequest, queue: DispatchQueue, onEvent: @escaping (Frame) -> Void,
         onClose: @escaping (Error) -> Void) {
        self.queue = queue
        self.onEvent = onEvent
        self.onClose = onClose
        #if DEBUG
        let url = request.url
        endpoint = "\(url?.scheme ?? "?")://\(url?.host ?? "?"):\(url?.port ?? (url?.scheme == "wss" ? 443 : 80))\(url?.path ?? "")"
        NSLog("[BLE2WiFi] WS opening %@ auth=%@", endpoint,
              request.value(forHTTPHeaderField: "Authorization") == nil ? "absent" : "present")
        #endif
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        session = URLSession(configuration: configuration, delegate: BridgeSessionDelegate(), delegateQueue: nil)
        task = session.webSocketTask(with: request)
        task.maximumMessageSize = 65536
    }

    deinit { session.invalidateAndCancel() }

    func start(onReady: @escaping () -> Void) {
        task.resume()
        receive()
        task.sendPing { [weak self] error in
            guard let self = self else { return }
            self.queue.async {
                guard !self.closed else { return }
                if let error = error { self.fail(error) }
                else {
                    self.ready = true
                    #if DEBUG
                    NSLog("[BLE2WiFi] WS ready %@ HTTP=%ld", self.endpoint,
                          (self.task.response as? HTTPURLResponse)?.statusCode ?? 0)
                    #endif
                    onReady()
                }
            }
        }
        queue.asyncAfter(deadline: .now() + 10) { [weak self] in
            guard let self = self, !self.closed, !self.ready else { return }
            self.fail(BLE2WiFiError("WebSocket handshake timed out"))
        }
    }

    func request(_ operation: String, _ fields: Frame, completion: @escaping Completion = { _ in }) {
        guard !closed, pending.count < 128 else {
            completion(.failure(BLE2WiFiError("BLE bridge is closed or busy")))
            return
        }
        let id = UUID().uuidString.lowercased()
        var frame = fields
        frame["v"] = 1
        frame["kind"] = "request"
        frame["op"] = operation
        frame["id"] = id
        guard let encoded = try? JSONSerialization.data(withJSONObject: frame), encoded.count <= 65536 else {
            completion(.failure(BLE2WiFiError("Invalid or oversized BLE bridge frame")))
            return
        }
        let timeout = DispatchWorkItem { [weak self] in
            guard let self = self, self.pending[id] != nil else { return }
            self.fail(BLE2WiFiError("BLE bridge request timed out: \(operation)"))
        }
        pending[id] = (completion, timeout)
        queue.asyncAfter(deadline: .now() + 8, execute: timeout)
        task.send(.string(String(decoding: encoded, as: UTF8.self))) { [weak self] error in
            guard let self = self, let error = error else { return }
            self.queue.async { self.fail(error) }
        }
    }

    private func receive() {
        task.receive { [weak self] result in
            guard let self = self else { return }
            self.queue.async {
                guard !self.closed else { return }
                switch result {
                case .success(.string(let text)):
                    self.handle(text)
                    if !self.closed { self.receive() }
                case .success:
                    self.fail(BLE2WiFiError("Expected a text WebSocket frame"))
                case .failure(let error):
                    self.fail(error)
                }
            }
        }
    }

    private func handle(_ text: String) {
        guard let frame = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? Frame,
              frame["v"] as? Int == 1 else {
            fail(BLE2WiFiError("Unsupported BLE bridge frame"))
            return
        }
        if frame["kind"] as? String == "event" {
            onEvent(frame)
        } else if frame["kind"] as? String == "result", let id = frame["id"] as? String,
                  let ok = frame["ok"] as? Bool, let (completion, timeout) = pending.removeValue(forKey: id) {
            timeout.cancel()
            if ok { completion(.success(frame)) }
            else { completion(.failure(BLE2WiFiError(frame["error"] as? String ?? "BLE request failed"))) }
        }
    }

    private func fail(_ error: Error) {
        guard !closed else { return }
        closed = true
        #if DEBUG
        NSLog("[BLE2WiFi] WS failed %@ phase=%@ elapsed=%.2fs HTTP=%ld", endpoint,
              ready ? "connected" : "handshake", Date().timeIntervalSince(startedAt),
              (task.response as? HTTPURLResponse)?.statusCode ?? 0)
        var cause: NSError? = error as NSError
        for depth in 0..<4 {
            guard let failure = cause else { break }
            NSLog("[BLE2WiFi] WS cause[%ld] %@ %ld", depth, failure.domain, failure.code)
            for key in ["_NSURLErrorNWPathKey", "_NSURLErrorNetworkUnavailableReasonKey",
                        "_kCFStreamErrorDomainKey", "_kCFStreamErrorCodeKey"] {
                if let value = failure.userInfo[key] {
                    NSLog("[BLE2WiFi] WS %@=%@", key, String(describing: value))
                }
            }
            cause = failure.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        let failure = error as NSError
        if failure.domain == NSURLErrorDomain && [-1001, -1004, -1009].contains(failure.code) {
            diagnoseTCPRoute()
        }
        #endif
        session.invalidateAndCancel()
        let outstanding = pending.values
        pending.removeAll()
        for (completion, timeout) in outstanding {
            timeout.cancel()
            completion(.failure(error))
        }
        onClose(error)
    }

    #if DEBUG
    private func diagnoseTCPRoute() {
        guard let url = task.originalRequest?.url, let host = url.host,
              let portNumber = UInt16(exactly: url.port ?? (url.scheme == "wss" ? 443 : 80)),
              let port = NWEndpoint.Port(rawValue: portNumber) else { return }
        let connection = NWConnection(host: NWEndpoint.Host(host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))),
                                      port: port, using: .tcp)
        let endpoint = self.endpoint
        connection.stateUpdateHandler = { state in
            switch state {
            case .ready:
                NSLog("[BLE2WiFi] TCP probe reached %@", endpoint)
                connection.cancel()
            case .waiting(let error), .failed(let error):
                let failure = error as NSError
                NSLog("[BLE2WiFi] TCP probe failed %@ (%@ %ld)", endpoint, failure.domain, failure.code)
                if let path = connection.currentPath {
                    NSLog("[BLE2WiFi] TCP route %@", String(describing: path))
                    if #available(iOS 14.2, macOS 11.0, *) {
                        NSLog("[BLE2WiFi] TCP route reason=%@", String(describing: path.unsatisfiedReason))
                    }
                }
                connection.cancel()
            default: break
            }
        }
        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + 3) {
            connection.stateUpdateHandler = nil
            connection.cancel()
        }
    }
    #endif
}
