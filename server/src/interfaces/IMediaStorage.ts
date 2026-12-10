import type { TDmMediaNamespace, TMediaReadResult, TSavedMedia } from '../types/message.js';

export interface IMediaStorage {
  save(namespace: TDmMediaNamespace, buffer: Buffer, mime: string): Promise<TSavedMedia>;
  getReadStream(namespace: TDmMediaNamespace, filename: string): Promise<TMediaReadResult | null>;
  delete(namespace: TDmMediaNamespace, filename: string): Promise<void>;
}
