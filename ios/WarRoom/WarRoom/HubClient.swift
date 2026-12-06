import Foundation

enum HubError: LocalizedError {
    case unreachable          // no connection / hub down: keep changes and try later
    case unauthorized         // token no longer valid: sign in again
    case rejected(String)     // the hub said no (4xx): retrying won't help

    var errorDescription: String? {
        switch self {
        case .unreachable: return "Can't reach the hub. Changes are kept and sent when you're back on the home Wi-Fi (or VPN)."
        case .unauthorized: return "You've been signed out. Sign in again."
        case .rejected(let m): return m
        }
    }
}

/// Talks to the hub. Tries each saved address in order (home first, then away/VPN) and remembers the one that answered.
final class HubClient: @unchecked Sendable {
    var addresses: [String]
    var token: String?
    private(set) var current: URL?
    private let session: URLSession

    init(addresses: [String], token: String?) {
        self.addresses = addresses
        self.token = token
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 20
        cfg.timeoutIntervalForResource = 600
        cfg.waitsForConnectivity = false
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: cfg)
    }

    /// "192.168.0.131:8080" -> "http://192.168.0.131:8080"
    static func normalise(_ s: String) -> String? {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return nil }
        let lower = t.lowercased()
        if !lower.hasPrefix("http://") && !lower.hasPrefix("https://") { t = "http://" + t }
        while t.hasSuffix("/") { t.removeLast() }
        guard let u = URL(string: t), u.host != nil else { return nil }
        return t
    }

    func findHub() async -> URL? {
        if let c = current, await ping(c) { return c }
        for a in addresses {
            guard let u = URL(string: a) else { continue }
            if await ping(u) { current = u; return u }
        }
        current = nil
        return nil
    }

    private func ping(_ base: URL) async -> Bool {
        var req = URLRequest(url: base.appendingPathComponent("ping"))
        req.timeoutInterval = 4
        do {
            let (_, r) = try await session.data(for: req)
            return (r as? HTTPURLResponse)?.statusCode == 200
        } catch { return false }
    }

    private static func encode(_ v: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return v.addingPercentEncoding(withAllowedCharacters: allowed) ?? v
    }

    private func makeRequest(_ method: String, _ path: String, query: [String: String]) async throws -> URLRequest {
        guard let base = await findHub() else { throw HubError.unreachable }
        var s = base.absoluteString + path
        if !query.isEmpty {
            s += "?" + query.map { Self.encode($0.key) + "=" + Self.encode($0.value) }.joined(separator: "&")
        }
        guard let url = URL(string: s) else { throw HubError.rejected("Bad address") }
        var req = URLRequest(url: url)
        req.httpMethod = method
        if let t = token { req.setValue("Bearer " + t, forHTTPHeaderField: "Authorization") }
        return req
    }

    private func check(_ data: Data, _ response: URLResponse) throws -> Data {
        guard let http = response as? HTTPURLResponse else { throw HubError.unreachable }
        if (200..<300).contains(http.statusCode) { return data }
        if http.statusCode == 401 { throw HubError.unauthorized }
        let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
        if (400..<500).contains(http.statusCode) { throw HubError.rejected(msg ?? "The hub refused that (\(http.statusCode))") }
        throw HubError.unreachable
    }

    @discardableResult
    func send(_ method: String, _ path: String, json: [String: Any]? = nil, query: [String: String] = [:]) async throws -> Data {
        var req = try await makeRequest(method, path, query: query)
        if let json {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
        }
        do {
            let (data, resp) = try await session.data(for: req)
            return try check(data, resp)
        } catch let e as HubError { throw e } catch { current = nil; throw HubError.unreachable }
    }

    func get<T: Decodable>(_ path: String, as type: T.Type) async throws -> T {
        let data = try await send("GET", path)
        do { return try JSONDecoder().decode(type, from: data) } catch {
            throw HubError.rejected("The hub sent something this app doesn't understand. Update the hub? (\(error.localizedDescription))")
        }
    }

    func upload(file: URL, path: String, query: [String: String], contentType: String) async throws -> Data {
        var req = try await makeRequest("POST", path, query: query)
        req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 300
        do {
            let (data, resp) = try await session.upload(for: req, fromFile: file)
            return try check(data, resp)
        } catch let e as HubError { throw e } catch { current = nil; throw HubError.unreachable }
    }
}
