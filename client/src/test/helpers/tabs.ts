import { IDBFactory } from 'fake-indexeddb';
import { WorkspaceDb } from '../../local/db';
import { LocalWorkspace } from '../../local/engine';
import type { ChannelFactory, ChannelLike, LocalOptions } from '../../local/engine';
import type { ClientWsMessage, ServerWsMessage } from '../../../../shared/types';
import type { Connection } from '../../services/types';

/** Linked fake BroadcastChannels: a message goes to every other member of the bus, never back to its sender. */
export function createBus() {
  const members = new Set<FakeChannel>();
  class FakeChannel implements ChannelLike {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    postMessage(data: unknown): void {
      const copy = structuredClone(data);
      for (const peer of members) {
        if (peer !== this) queueMicrotask(() => peer.onmessage?.({ data: copy }));
      }
    }
    close(): void {
      members.delete(this);
    }
  }
  const factory: ChannelFactory = () => {
    const channel = new FakeChannel();
    members.add(channel);
    return channel;
  };
  return { factory, size: () => members.size };
}

export async function settle(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

let counter = 0;

/** A fresh IndexedDB, so each test starts with no saved data. */
export function freshFactory(): IDBFactory {
  counter += 1;
  return new IDBFactory();
}

export function openTab(factory: IDBFactory, channel: ChannelFactory | null, extra: Partial<LocalOptions> = {}): LocalWorkspace {
  let n = 0;
  const tabId = extra.tabId ?? `tab${++counter}`;
  return new LocalWorkspace({
    db: new WorkspaceDb(factory, 'syncboard-test'),
    channel,
    tabId,
    helloWaitMs: 0,
    heartbeatMs: 3_600_000,
    newId: () => `${tabId}-id${++n}`,
    ...extra,
  });
}

export interface TestClient {
  conn: Connection;
  frames: ServerWsMessage[];
  statuses: string[];
  send: (msg: ClientWsMessage) => Promise<void>;
  last: <T extends ServerWsMessage['type']>(type: T) => Extract<ServerWsMessage, { type: T }> | undefined;
  clear: () => void;
}

export function connectClient(workspace: LocalWorkspace): TestClient {
  const frames: ServerWsMessage[] = [];
  const statuses: string[] = [];
  const conn = workspace.connect({ onMessage: (m) => frames.push(m), onStatus: (s) => statuses.push(s) });
  return {
    conn,
    frames,
    statuses,
    send: async (msg) => {
      conn.send(msg);
      await settle();
    },
    last: (type) => [...frames].reverse().find((f) => f.type === type) as never,
    clear: () => { frames.length = 0; },
  };
}

export const join = (board: string, name = 'You'): ClientWsMessage => ({ type: 'join_board', board_id: board, user_name: name, color: '#0b6bcb' });
