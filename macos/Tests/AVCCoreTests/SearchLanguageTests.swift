@testable import AVCCore
import Testing

@Suite("Search grammar and tag rules")
struct SearchLanguageTests {
    @Test(arguments: [
        ("Sunset Beach", false, "sunset AND beach"),
        ("sun*", false, "sun*"),
        ("sun beach", true, "sun* AND beach*"),
        ("\"golden hour\" lake", false, "\"golden hour\" AND lake"),
        ("DROP TABLE; -- NEAR/2", false, "drop AND table AND near AND 2"),
    ])
    func matchExpression(query: String, broad: Bool, expected: String) throws {
        #expect(try ParsedSearch(query).matchExpression(equivalents: [:], broad: broad) == expected)
    }

    @Test(arguments: ["", "   ", "--- ;;", "\"\""])
    func queriesWithoutTerms(_ query: String) {
        #expect(throws: CatalogError.emptySearchQuery) { _ = try ParsedSearch(query) }
    }

    @Test(arguments: [
        ("Łódź Śródmieście", "lodz-srodmiescie"), ("  Beach -- House ", "beach-house"), ("Straße", "strasse"),
        ("日本", ""), (String(repeating: "a", count: 50), String(repeating: "a", count: 40)),
    ])
    func tagNormalization(value: String, expected: String) {
        #expect(TagNormalization.normalize(value) == expected)
    }

    @Test func folderIdentityIgnoresUnicodeNormalizationForm() {
        let decomposed = "/a/zaz\u{307}o\u{301}\u{142}c\u{301}"
        #expect(FolderIdentity.derivedID(forPath: "/a/zażółć") == FolderIdentity.derivedID(forPath: decomposed))
    }
}
