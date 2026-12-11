import Foundation
#if DEBUG
import Network
#endif

public enum BLE2WiFiConfiguration {
    public static let configurationRequiredNotification = Notification.Name("BLE2WiFiConfigurationRequired")
    private static let lock = NSLock()
    private static var request: URLRequest?
    #if DEBUG
    private static var warnedHosts: Set<String> = []
    #endif

    /// Configures the bridge with a parsed endpoint URL.
    ///
    /// For local debugging the endpoint is forgiving: `http`/`https` map to
    /// `ws`/`wss`, a missing or root path becomes `/ble`, and a trailing slash
    /// is removed. Pass `allowInsecure: true` to permit plain `ws://`.
    public static func configure(url: URL, bearerToken: String? = nil, allowInsecure: Bool = false) throws {
        guard let endpoint = normalizedURL(url) else {
            throw BLE2WiFiError("Invalid WebSocket endpoint: \(url.absoluteString)")
        }
        let scheme = endpoint.scheme?.lowercased()
        guard endpoint.host != nil, endpoint.user == nil, endpoint.password == nil, endpoint.fragment == nil,
              scheme == "wss" || (allowInsecure && scheme == "ws") else {
            throw BLE2WiFiError("Expected a wss endpoint (ws requires allowInsecure)")
        }
        var configured = URLRequest(url: endpoint)
        if let bearerToken = bearerToken {
            configured.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "Authorization")
        }
        #if DEBUG
        warnAboutLocalNetworkSetup(endpoint)
        #endif
        lock.lock()
        defer { lock.unlock() }
        request = configured
    }

    /// Configures the bridge from the endpoint text shown by the desktop console.
    ///
    /// `192.168.1.20:8765`, `http://192.168.1.20:8765/` and
    /// `ws://192.168.1.20:8765/ble` are all accepted; the scheme defaults to
    /// `ws://` and the path defaults to `/ble`.
    public static func configure(endpoint: String, bearerToken: String? = nil, allowInsecure: Bool = false) throws {
        let text = endpoint.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { throw BLE2WiFiError("WebSocket endpoint is empty") }
        let candidate = text.contains("://") ? text : "ws://" + text
        guard let url = URL(string: candidate) else {
            throw BLE2WiFiError("Invalid WebSocket endpoint: \(text)")
        }
        try configure(url: url, bearerToken: bearerToken, allowInsecure: allowInsecure)
    }

    static func normalizedURL(_ input: URL) -> URL? {
        guard var components = URLComponents(url: input, resolvingAgainstBaseURL: false),
              let host = components.host, !host.isEmpty else { return nil }
        switch components.scheme?.lowercased() {
        case "http": components.scheme = "ws"
        case "https": components.scheme = "wss"
        default: break
        }
        var path = components.path
        if path.isEmpty || path == "/" { path = "/ble" }
        while path.count > 1 && path.hasSuffix("/") { path.removeLast() }
        components.path = path
        components.query = nil
        components.fragment = nil
        return components.url
    }

    static func currentRequest() -> URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return request
    }

    #if DEBUG
    /// Emits actionable warnings when a real-device LAN connection is certain
    /// to fail because the host app's Info.plist is not configured for it.
    private static func warnAboutLocalNetworkSetup(_ url: URL) {
        guard url.scheme?.lowercased() == "ws", let host = url.host, isLocalHost(host) else { return }
        var messages: [String] = []
        if let address = ipv4Address(host), #available(iOS 17.0, macOS 14.0, *),
           !hasInsecureLoadException(for: host) {
            let range = suggestedRange(for: address)
            messages.append("App Transport Security blocks ws:// to the LAN address \(host) on iOS 17 and later. " +
                "Add NSExceptionDomains[\"\(host)\"] (or the private range \(range)) with " +
                "NSExceptionAllowsInsecureHTTPLoads=true to the host app Info.plist, or use wss://. See ios/README.md.")
        }
        if Bundle.main.object(forInfoDictionaryKey: "NSLocalNetworkUsageDescription") == nil {
            messages.append("NSLocalNetworkUsageDescription is missing from the host app Info.plist, so iOS 14 and later " +
                "cannot show the Local Network permission prompt and will block local network access.")
        }
        guard !messages.isEmpty else { return }
        lock.lock()
        let firstWarning = warnedHosts.insert(host.lowercased()).inserted
        lock.unlock()
        guard firstWarning else { return }
        for message in messages { NSLog("[BLE2WiFi] %@", message) }
    }

    private static func isLocalHost(_ host: String) -> Bool {
        let lower = host.lowercased()
        if lower == "localhost" || lower.hasSuffix(".local") { return true }
        if let address = ipv4Address(lower) {
            return address >> 24 == 127 || address >> 24 == 10 || address >> 20 == 0xAC1 ||
                address >> 16 == 0xC0A8 || address >> 16 == 0xA9FE
        }
        return lower.contains(":")
    }

    private static func hasInsecureLoadException(for host: String) -> Bool {
        guard let settings = Bundle.main.object(forInfoDictionaryKey: "NSAppTransportSecurity") as? [String: Any] else {
            return false
        }
        if settings["NSAllowsArbitraryLoads"] as? Bool == true { return true }
        guard let domains = settings["NSExceptionDomains"] as? [String: Any] else { return false }
        let address = ipv4Address(host)
        for (domain, value) in domains {
            let options = value as? [String: Any] ?? [:]
            let allowsInsecure = options["NSExceptionAllowsInsecureHTTPLoads"] as? Bool == true ||
                options["NSExceptionAllowsArbitraryLoads"] as? Bool == true
            guard allowsInsecure else { continue }
            if domain.caseInsensitiveCompare(host) == .orderedSame { return true }
            if let address = address, let range = maskedRange(domain), address & range.mask == range.base { return true }
        }
        return false
    }

    private static func ipv4Address(_ host: String) -> UInt32? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var value: UInt32 = 0
        for part in parts {
            guard let byte = UInt32(String(part)), byte <= 255 else { return nil }
            value = value << 8 | byte
        }
        return value
    }

    private static func maskedRange(_ text: String) -> (base: UInt32, mask: UInt32)? {
        let parts = text.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false)
        guard parts.count == 2, let address = ipv4Address(String(parts[0])),
              let bits = UInt32(String(parts[1])), bits <= 32 else { return nil }
        let mask: UInt32 = bits == 0 ? 0 : 0xFFFF_FFFF << (32 - bits)
        return (address & mask, mask)
    }

    private static func suggestedRange(for address: UInt32) -> String {
        switch address >> 24 {
        case 10: return "10.0.0.0/8"
        case 172: return "172.16.0.0/12"
        case 192: return "192.168.0.0/16"
        case 169: return "169.254.0.0/16"
        default: return "\(addressString(address))/32"
        }
    }

    private static func addressString(_ address: UInt32) -> String {
        [(address >> 24) & 0xFF, (address >> 16) & 0xFF, (address >> 8) & 0xFF, address & 0xFF]
            .map(String.init).joined(separator: ".")
    }
    #endif
}

@objc(BLE2WiFiBridge)
public final class ObjectiveCBridge: NSObject {
    @objc(configureWithURL:bearerToken:allowInsecure:error:)
    public static func configure(url: URL, bearerToken: String?, allowInsecure: Bool) throws {
        try BLE2WiFiConfiguration.configure(url: url, bearerToken: bearerToken, allowInsecure: allowInsecure)
    }

    @objc(configureWithEndpoint:bearerToken:allowInsecure:error:)
    public static func configure(endpoint: String, bearerToken: String?, allowInsecure: Bool) throws {
        try BLE2WiFiConfiguration.configure(endpoint: endpoint, bearerToken: bearerToken, allowInsecure: allowInsecure)
    }
}

public struct BLE2WiFiError: LocalizedError {
    public let message: String
    /// False for configuration errors (ATS, wrong token, wrong path) that a
    /// reconnect cannot fix.
    let recoverable: Bool
    public var errorDescription: String? { message }

    init(_ message: String, recoverable: Bool = true) {
        self.message = message
        self.recoverable = recoverable
    }
}

typealias Frame = [String: Any]

private final class BridgeSessionDelegate: NSObject, URLSessionWebSocketDelegate {
    var onOpen: (() -> Void)?
    var onWaitingForConnectivity: (() -> Void)?
    #if DEBUG
    private let traceID: String

    init(traceID: String) {
        self.traceID = traceID
        super.init()
    }
    #endif

    func urlSession(_ session: URLSession, taskIsWaitingForConnectivity task: URLSessionTask) {
        #if DEBUG
        NSLog("[BLE2WiFi][WS %@] URLSession waiting for connectivity task=%ld", traceID, task.taskIdentifier)
        #endif
        onWaitingForConnectivity?()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        #if DEBUG
        NSLog("[BLE2WiFi][WS %@] metrics duration=%.3fs transactions=%ld redirects=%ld", traceID,
              metrics.taskInterval.duration, metrics.transactionMetrics.count, metrics.redirectCount)
        if let last = metrics.transactionMetrics.last {
            NSLog("[BLE2WiFi][WS %@] transport local=%@:%@ remote=%@:%@ protocol=%@ proxy=%d cellular=%d reused=%d HTTP=%ld", traceID,
                  last.localAddress ?? "nil", last.localPort.map { String(describing: $0) } ?? "nil",
                  last.remoteAddress ?? "nil", last.remotePort.map { String(describing: $0) } ?? "nil",
                  last.networkProtocolName ?? "nil", last.isProxyConnection, last.isCellular, last.isReusedConnection,
                  (last.response as? HTTPURLResponse)?.statusCode ?? 0)
        }
        #endif
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocolName: String?) {
        #if DEBUG
        NSLog("[BLE2WiFi][WS %@] handshake opened protocol=%@", traceID, protocolName ?? "none")
        #endif
        onOpen?()
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        #if DEBUG
        NSLog("[BLE2WiFi][WS %@] peer closed code=%ld reasonBytes=%ld", traceID, closeCode.rawValue, reason?.count ?? 0)
        #endif
    }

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
    private let endpoint: String
    private var pending: [String: (Completion, DispatchWorkItem)] = [:]
    private var closed = false
    private var ready = false
    private var waitingForConnectivity = false
    private var handshakeTimeout: DispatchWorkItem?
    private var readyHandler: (() -> Void)?
    private let onEvent: (Frame) -> Void
    private let onClose: (Error) -> Void
    #if DEBUG
    private let traceID: String
    private let startedAt = Date()
    #endif

    init(request: URLRequest, queue: DispatchQueue, onEvent: @escaping (Frame) -> Void,
         onClose: @escaping (Error) -> Void) {
        self.queue = queue
        self.onEvent = onEvent
        self.onClose = onClose
        let url = request.url
        let scheme = url?.scheme ?? "?"
        let defaultPort = scheme == "wss" ? 443 : 80
        endpoint = "\(scheme)://\(url?.host ?? "?"):\(url?.port ?? defaultPort)\(url?.path ?? "")"
        #if DEBUG
        let traceID = String(UUID().uuidString.prefix(8))
        self.traceID = traceID
        NSLog("[BLE2WiFi][WS %@] opening %@ auth=%@ pid=%ld bundle=%@", traceID, endpoint,
              request.value(forHTTPHeaderField: "Authorization") == nil ? "absent" : "present",
              ProcessInfo.processInfo.processIdentifier, Bundle.main.bundleIdentifier ?? "nil")
        #endif
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        // iOS 14+ may deny the first local network operation while the Local
        // Network permission alert is on screen. Waiting for connectivity lets
        // the same attempt succeed after the user grants access.
        configuration.waitsForConnectivity = true
        #if DEBUG
        NSLog("[BLE2WiFi][WS %@] configuration waitsForConnectivity=%d cellular=%d constrained=%d expensive=%d", traceID,
              configuration.waitsForConnectivity, configuration.allowsCellularAccess,
              configuration.allowsConstrainedNetworkAccess, configuration.allowsExpensiveNetworkAccess)
        let delegate = BridgeSessionDelegate(traceID: traceID)
        #else
        let delegate = BridgeSessionDelegate()
        #endif
        session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        task = session.webSocketTask(with: request)
        task.maximumMessageSize = 65536
        delegate.onOpen = { [weak self] in self?.queue.async { self?.markReady() } }
        delegate.onWaitingForConnectivity = { [weak self] in self?.queue.async { self?.markWaiting() } }
    }

    deinit {
        handshakeTimeout?.cancel()
        session.invalidateAndCancel()
    }

    func start(onReady: @escaping () -> Void) {
        readyHandler = onReady
        task.resume()
        receive()
        scheduleHandshakeTimeout(15)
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

    private func markReady() {
        guard !closed, !ready else { return }
        ready = true
        waitingForConnectivity = false
        handshakeTimeout?.cancel()
        handshakeTimeout = nil
        #if DEBUG
        NSLog("[BLE2WiFi][WS %@] ready %@ HTTP=%ld", traceID, endpoint,
              (task.response as? HTTPURLResponse)?.statusCode ?? 0)
        #endif
        let handler = readyHandler
        readyHandler = nil
        handler?()
    }

    private func markWaiting() {
        guard !closed, !ready, !waitingForConnectivity else { return }
        waitingForConnectivity = true
        // The Local Network permission alert needs a human response; keep the
        // connection attempt alive long enough for the user to answer it.
        scheduleHandshakeTimeout(90)
    }

    private func scheduleHandshakeTimeout(_ seconds: TimeInterval) {
        handshakeTimeout?.cancel()
        let timeout = DispatchWorkItem { [weak self] in
            guard let self = self, !self.closed, !self.ready else { return }
            let message = self.waitingForConnectivity
                ? "WebSocket handshake timed out while waiting for local network access. " +
                    "Allow the Local Network permission for this app, then retry. (\(self.endpoint))"
                : "WebSocket handshake timed out: \(self.endpoint)"
            self.fail(BLE2WiFiError(message))
        }
        handshakeTimeout = timeout
        queue.asyncAfter(deadline: .now() + seconds, execute: timeout)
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
        handshakeTimeout?.cancel()
        handshakeTimeout = nil
        #if DEBUG
        NSLog("[BLE2WiFi][WS %@] failed %@ phase=%@ elapsed=%.2fs HTTP=%ld", traceID, endpoint,
              ready ? "connected" : "handshake", Date().timeIntervalSince(startedAt),
              (task.response as? HTTPURLResponse)?.statusCode ?? 0)
        let original = error as NSError
        var cause: NSError? = original
        for depth in 0..<4 {
            guard let failure = cause else { break }
            NSLog("[BLE2WiFi][WS %@] cause[%ld] %@ %ld", traceID, depth, failure.domain, failure.code)
            for key in ["_NSURLErrorNWPathKey", "_NSURLErrorNetworkUnavailableReasonKey",
                        "_kCFStreamErrorDomainKey", "_kCFStreamErrorCodeKey"] {
                if let value = failure.userInfo[key] {
                    NSLog("[BLE2WiFi][WS %@] %@=%@", traceID, key, String(describing: value))
                }
            }
            cause = failure.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        if original.domain == NSURLErrorDomain && [-1001, -1003, -1004, -1009].contains(original.code) {
            diagnoseTCPRoute()
        }
        #endif
        let described = describe(error)
        session.invalidateAndCancel()
        let outstanding = pending.values
        pending.removeAll()
        for (completion, timeout) in outstanding {
            timeout.cancel()
            completion(.failure(described))
        }
        onClose(described)
    }

    /// Turns low-level URLSession failures into the concrete setup step that is
    /// missing, so a real-device LAN connection can be diagnosed from the log.
    private func describe(_ error: Error) -> Error {
        if let status = (task.response as? HTTPURLResponse)?.statusCode {
            switch status {
            case 401:
                return BLE2WiFiError("HTTP 401: the Bearer token was rejected. Copy the token of the current desktop listener. (\(endpoint))",
                                     recoverable: false)
            case 403:
                return BLE2WiFiError("HTTP 403: the desktop listener rejected the WebSocket upgrade. Use a non-browser client and the /ble path. (\(endpoint))",
                                     recoverable: false)
            case 404:
                return BLE2WiFiError("HTTP 404: the WebSocket path must be /ble. (\(endpoint))", recoverable: false)
            case 503:
                return BLE2WiFiError("HTTP 503: the desktop listener reached its session limit. Disconnect unused clients and retry. (\(endpoint))",
                                     recoverable: true)
            default: break
            }
        }
        let failure = error as NSError
        guard failure.domain == NSURLErrorDomain else { return error }
        let code = URLError.Code(rawValue: failure.code)
        switch code {
        case .appTransportSecurityRequiresSecureConnection:
            return BLE2WiFiError("App Transport Security blocked the ws:// connection. On iOS 17 and later, add the " +
                "LAN address (or its private CIDR range) to NSExceptionDomains with NSExceptionAllowsInsecureHTTPLoads=true " +
                "in the host Info.plist, or use wss://. (\(endpoint))", recoverable: false)
        case .notConnectedToInternet:
            return BLE2WiFiError("The device could not reach \(endpoint). Check that the phone and the desktop are on the " +
                "same Wi-Fi, allow the Local Network permission for this app, and allow incoming connections in the " +
                "macOS firewall.", recoverable: true)
        case .cannotConnectToHost, .timedOut:
            return BLE2WiFiError("Could not connect to \(endpoint) (NSURLError \(code.rawValue)). Start the desktop " +
                "listener on the LAN interface, keep both devices on the same subnet, and allow the port through the " +
                "macOS firewall.", recoverable: true)
        case .cannotFindHost:
            return BLE2WiFiError("Cannot resolve the host in \(endpoint). Use the IP address shown by the desktop listener.",
                                 recoverable: false)
        case .networkConnectionLost:
            return BLE2WiFiError("The network connection to \(endpoint) was lost.", recoverable: true)
        case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate,
             .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot:
            return BLE2WiFiError("The wss:// TLS handshake to \(endpoint) failed. Use a certificate the device trusts " +
                "or switch to ws:// with allowInsecure for local debugging.", recoverable: false)
        default:
            return error
        }
    }

    #if DEBUG
    private func diagnoseTCPRoute() {
        guard let url = task.originalRequest?.url, let host = url.host,
              let portNumber = UInt16(exactly: url.port ?? (url.scheme == "wss" ? 443 : 80)),
              let port = NWEndpoint.Port(rawValue: portNumber) else { return }
        let probe = BridgeRouteProbe(host: host, port: port, endpoint: endpoint, traceID: traceID, queue: queue)
        probe.start()
    }
    #endif
}

#if DEBUG
private final class BridgeRouteProbe {
    private let connection: NWConnection
    private let endpoint: String
    private let traceID: String
    private let queue: DispatchQueue
    private let startedAt = Date()
    private var finished = false

    init(host: String, port: NWEndpoint.Port, endpoint: String, traceID: String, queue: DispatchQueue) {
        connection = NWConnection(host: NWEndpoint.Host(host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))),
                                  port: port, using: .tcp)
        self.endpoint = endpoint
        self.traceID = traceID
        self.queue = queue
    }

    func start() {
        connection.pathUpdateHandler = { [weak self] path in
            guard let self = self, !self.finished else { return }
            self.logPath(path)
        }
        connection.stateUpdateHandler = { [weak self] state in
            guard let self = self, !self.finished else { return }
            NSLog("[BLE2WiFi][TCP %@] state=%@ elapsed=%.2fs target=%@", self.traceID,
                  String(describing: state), Date().timeIntervalSince(self.startedAt), self.endpoint)
            if let path = self.connection.currentPath { self.logPath(path) }
            switch state {
            case .ready:
                NSLog("[BLE2WiFi][TCP %@] reached %@", self.traceID, self.endpoint)
                self.finish()
            case .failed:
                self.finish()
            case .cancelled:
                self.finished = true
            default:
                break // .waiting can recover when the user grants local-network access.
            }
        }
        connection.start(queue: queue)
        // Retain the probe independently of the failed WebSocket until observation finishes.
        queue.asyncAfter(deadline: .now() + 15) {
            guard !self.finished else { return }
            NSLog("[BLE2WiFi][TCP %@] observation ended after 15s", self.traceID)
            self.finish()
        }
    }

    private func logPath(_ path: NWPath) {
        NSLog("[BLE2WiFi][TCP %@] route=%@ local=%@ remote=%@ gateways=%@", traceID, String(describing: path),
              String(describing: path.localEndpoint), String(describing: path.remoteEndpoint), String(describing: path.gateways))
        if path.status == .unsatisfied, #available(iOS 14.2, macOS 11.0, *) {
            NSLog("[BLE2WiFi][TCP %@] unsatisfiedReason=%@", traceID, String(describing: path.unsatisfiedReason))
        }
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        connection.cancel()
    }
}
#endif
