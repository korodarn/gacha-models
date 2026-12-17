export type PullerGameId = "wuwa" | "nte" | "ake" | "mongil";

export interface PullerListItem {
  id: string;
  slug: string;
  name: string;
  isSkin: boolean;
  meta: string;
  query: string;
}

export interface PullerListResponse {
  ok: boolean;
  game: PullerGameId;
  items: PullerListItem[];
  error?: string;
}

export type PullStreamEvent =
  | {
      type: "start";
      game: PullerGameId;
      total: number;
      targets: string[];
    }
  | {
      type: "progress";
      line: string;
      stream: "stdout" | "stderr";
      target?: string;
    }
  | {
      type: "item_done";
      index: number;
      total: number;
      target: string;
    }
  | {
      type: "done";
      ok: boolean;
      pulled: number;
      total: number;
      error?: string;
    };
