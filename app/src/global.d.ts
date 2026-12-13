import type { AddResult, LogCounts, LogEntry, Settings, Stats, Task } from './lib';

declare global {
  interface Window {
    fastdl: {
      listTasks(): Promise<Task[]>;
      addTasks(payload: { urls: string; dir?: string; connections?: number }): Promise<AddResult>;
      pauseTask(id: string): Promise<boolean>;
      resumeTask(id: string): Promise<boolean>;
      removeTask(id: string, deleteFile?: boolean): Promise<boolean>;
      taskDetail(id: string): Promise<Task | null>;
      openFolder(id: string): Promise<boolean>;
      openFile(id: string): Promise<boolean>;
      getStats(): Promise<Stats>;
      getSettings(): Promise<Settings>;
      saveSettings(patch: Partial<Settings>): Promise<Settings>;
      pickDirectory(): Promise<string | null>;
      pickTorrentFiles(): Promise<string[]>;
      getVersion(): Promise<string>;
      onTasks(cb: (list: Task[]) => void): () => void;
      onStats(cb: (stats: Stats) => void): () => void;
      logs: {
        list(filter?: { level?: string; keyword?: string; taskId?: string }): Promise<LogEntry[]>;
        counts(): Promise<LogCounts>;
        ack(): Promise<LogCounts>;
        clear(): Promise<boolean>;
        exportFile(): Promise<{ path: string; count: number } | null>;
        onAppend(cb: (entry: LogEntry) => void): () => void;
        onCounts(cb: (counts: LogCounts) => void): () => void;
      };
      platform: string;
      onOpenSettings(cb: () => void): () => void;
      win: {
        minimize(): void;
        toggleMaximize(): void;
        close(): void;
      };
    };
  }
}

export {};
