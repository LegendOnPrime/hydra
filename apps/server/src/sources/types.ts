import type {
  OutputLine,
  RuntimeMode,
  ServerMessage,
  SpawnRequest,
  SpawnResult,
} from '@hydra/shared';

export type Emit = (messages: readonly ServerMessage[]) => void;

/**
 * A runtime source owns one `World` and pushes deltas into the hub.
 *
 * LIVE and MOCK are separate implementations that are never both running.
 * Switching modes stops one and starts the other, so there is no code path in
 * which a mock record can reach a client that believes it is in LIVE mode.
 */
export interface RuntimeSource {
  readonly mode: RuntimeMode;

  /** Begin producing. Must emit a `snapshot` message first. */
  start(emit: Emit): Promise<void> | void;

  stop(): Promise<void> | void;

  /** Current full state, for a client that connects mid-run. */
  snapshotMessage(): ServerMessage;

  /** Buffered output for one agent, for the terminal pane. */
  outputFor(agentId: string): readonly OutputLine[];

  /**
   * Attempt a spawn. Implementations that cannot really spawn must return
   * `accepted: false` with a reason rather than faking an agent.
   */
  spawn(request: SpawnRequest): Promise<SpawnResult>;

  /** False when the underlying data source is missing or unreadable. */
  isHealthy(): boolean;
}
