import type { Board, ClientWsMessage, ServerWsMessage } from '../../../shared/types';

export type ConnectionStatus = 'connecting' | 'open' | 'reconnecting';

export interface ConnectHandlers {
  onMessage: (msg: ServerWsMessage) => void;
  /** `retryInMs` is set while waiting to reconnect. */
  onStatus: (status: ConnectionStatus, retryInMs?: number) => void;
}

export interface Connection {
  send: (msg: ClientWsMessage) => void;
  close: () => void;
}

/** Everything the app needs from the outside: the board list and one live connection. */
export interface Services {
  isDemo: boolean;
  defaultName: string;
  loadBoards: () => Promise<Board[]>;
  connect: (handlers: ConnectHandlers) => Connection;
  /** Demo only: restore the sample data. */
  reset?: () => void;
  /** Browser workspace only: board and column management. Cards also keep labels and a due date. */
  workspace?: WorkspaceApi;
  /** Browser workspace only: called when another tab adds, renames or removes boards. Returns a function that stops listening. */
  onBoardsChanged?: (listener: () => void) => () => void;
}

/** Board and column management for a browser workspace. Each call is refused with a readable message when it is stale or invalid. */
export interface WorkspaceApi {
  createBoard: (title: string, description: string) => Promise<Board>;
  renameBoard: (id: string, title: string, description: string) => Promise<void>;
  deleteBoard: (id: string) => Promise<void>;
  addColumn: (boardId: string, title: string) => Promise<void>;
  renameColumn: (boardId: string, columnId: string, title: string) => Promise<void>;
  moveColumn: (boardId: string, columnId: string, delta: -1 | 1) => Promise<void>;
  deleteColumn: (boardId: string, columnId: string) => Promise<void>;
}
