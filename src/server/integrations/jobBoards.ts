export interface JobBoardProvider {
  name: string;
  publish(job: { id: string; title: string; location: string; url: string }): Promise<{ externalId: string }>;
  unpublish(externalId: string): Promise<void>;
}
/** Mock job board: records nothing externally. Real boards need per-board API contracts and credentials. */
export class MockJobBoardProvider implements JobBoardProvider {
  name = 'mock';
  async publish(job: { id: string }) {
    return { externalId: `mock-board-${job.id.slice(0, 8)}` };
  }
  async unpublish() {}
}
