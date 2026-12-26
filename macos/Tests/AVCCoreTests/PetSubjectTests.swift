import AVCCore
import AVCSynthetic
import Testing

@Suite("Pets catalogued by the desktop app never appear as people")
struct PetSubjectTests {
    @Test func petsStayOutOfPeople() async throws {
        let fixture = try SyntheticHome()
        let before = try await fixture.library()
        let people = try await before.people()
        let facets = try await before.facets().people

        let writer = try CatalogWriter(path: fixture.home.catalogDatabase)
        try writer.execute(
            """
            INSERT INTO people (person_id, display_name, created_at, centroid, exemplar_count, kind)
            VALUES ('pet-1', 'Rex', '2026-01-01T00:00:00.000Z', zeroblob(1536), 2, 'pet');
            INSERT INTO face_observations (obs_id, fingerprint, frame_ts_s, bbox_json, embedding, quality, person_id, media, kind, species)
            SELECT fingerprint || ':pet:0:0', fingerprint, 0, '{"x":0,"y":0,"width":1,"height":1}', zeroblob(1536), 0.9, 'pet-1', 'video', 'pet', 'dog'
            FROM files LIMIT 3;
            """
        )

        let after = try await fixture.library()
        #expect(try await after.people() == people)
        #expect(try await after.facets().people == facets)
    }
}
