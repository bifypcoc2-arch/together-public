import ExpoModulesCore
import Foundation
import Security

public enum TogetherCredentials {
    private static let service = "app.together.automation"
    private static let account = "device"
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    public struct Credential: Codable {
        public let url: URL
        public let key: String
    }

    public static func save(_ endpoint: String, _ key: String) throws {
        guard let url = URL(string: endpoint), url.scheme == "https",
              url.host != nil, url.user == nil, url.password == nil, key.count == 64 else {
            throw NSError(domain: service, code: 400)
        }
        let data = try JSONEncoder().encode(Credential(url: url, key: key))
        let status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var attributes = query
            attributes[kSecValueData as String] = data
            attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let added = SecItemAdd(attributes as CFDictionary, nil)
            guard added == errSecSuccess else { throw NSError(domain: service, code: Int(added)) }
        } else if status != errSecSuccess {
            throw NSError(domain: service, code: Int(status))
        }
    }

    public static func load() throws -> Credential {
        var attributes = query
        attributes[kSecReturnData as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else {
            throw NSError(domain: service, code: Int(status))
        }
        return try JSONDecoder().decode(Credential.self, from: data)
    }

    public static func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw NSError(domain: service, code: Int(status))
        }
    }
}

public class TogetherNativeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("TogetherNative")
        AsyncFunction("configure") { (endpoint: String, key: String) in
            try TogetherCredentials.save(endpoint, key)
        }
        AsyncFunction("clear") {
            try TogetherCredentials.clear()
        }
    }
}
