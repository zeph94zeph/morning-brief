import { z } from "zod";
import { config as loadDotenv } from "dotenv";

// プロジェクトルートの .env を自動読み込み（ファイルがなくても無視）
loadDotenv();

const baseSchema = z.object({
  JINA_API_KEY: z.string().min(1),
  // 分析は Claude が本命。未設定だと毎日簡易版になる（空文字は未設定扱い）
  ANTHROPIC_API_KEY: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  // 代替案の Gemini を使うとき（settings.claude.enabled=false）だけ必要
  GEMINI_API_KEY: z
    .string()
    .optional()
    .transform((v) => (v ? v : undefined)),
  LINE_CHANNEL_ACCESS_TOKEN: z.string().min(1),
  LINE_USER_ID: z.string().min(1),
  LINE_USER_ID_2: z.string().optional(),
  USE_SAMPLE_DATA: z
    .enum(["true", "false", ""])
    .default("false")
    .transform((v) => v === "true"),
  USE_RSS: z
    .enum(["true", "false", ""])
    .default("false")
    .transform((v) => v === "true"),
  // true にすると LINE に送らず、音声も作らず、配信文をログに出すだけにする（試運転用）
  DRY_RUN: z
    .enum(["true", "false", ""])
    .default("false")
    .transform((v) => v === "true"),
  // 予備の起動で配信するときに、ワークフローが理由を入れる（no_main_run / main_run_failed）。
  // 知らない値でも配信は止めない（お知らせを載せないだけ）
  LATE_REASON: z.string().optional(),
  // アプリの通知を受け取る端末（1行に1台）。アプリの「設定」画面でコピーしたもの
  PUSH_TARGETS: z.string().optional(),
});

// 失敗の知らせ（npm run notify-failure）とアプリの通知（npm run notify-app）に要る環境変数
const notifySchema = z.object({
  LINE_CHANNEL_ACCESS_TOKEN: z.string().optional(),
  // 何が失敗したか。app=ニュースはできたが通知を送れなかった / routine=定時 / backup=予備 / manual=手動
  FAILED_TRIGGER: z.enum(["app", "routine", "backup", "manual"]).catch("manual"),
  RUN_URL: z.string().default(""),
  PUSH_TARGETS: z.string().optional(),
  // アプリのページを公開できたか（notify-app 用）
  PUBLISHED: z
    .enum(["true", "false", ""])
    .default("false")
    .transform((v) => v === "true"),
  // true にすると、朝の配信とは別にテスト通知だけを送る（notify-app 用）
  PUSH_TEST: z
    .enum(["true", "false", ""])
    .default("false")
    .transform((v) => v === "true"),
  DRY_RUN: z
    .enum(["true", "false", ""])
    .default("false")
    .transform((v) => v === "true"),
});

export type NotifyConfig = z.infer<typeof notifySchema>;

export function loadNotifyConfig(): NotifyConfig {
  const result = notifySchema.safeParse(process.env);
  if (!result.success) {
    reportAndExit("環境変数の検証に失敗しました", result.error);
  }
  return result.data;
}

const xSchema = z.object({
  X_CONSUMER_KEY: z.string().min(1),
  X_CONSUMER_SECRET: z.string().min(1),
  X_ACCESS_TOKEN: z.string().min(1),
  X_ACCESS_TOKEN_SECRET: z.string().min(1),
});

type BaseParsed = z.infer<typeof baseSchema>;
type XParsed = z.infer<typeof xSchema>;
type Common = Omit<BaseParsed, "USE_SAMPLE_DATA" | "USE_RSS">;

export type Config =
  | (Common & { USE_SAMPLE_DATA: true;  USE_RSS: boolean })
  | (Common & { USE_SAMPLE_DATA: false; USE_RSS: true  })
  | (Common & { USE_SAMPLE_DATA: false; USE_RSS: false } & XParsed);

export function loadConfig(): Config {
  const baseResult = baseSchema.safeParse(process.env);
  if (!baseResult.success) {
    reportAndExit("環境変数の検証に失敗しました", baseResult.error);
  }

  const { USE_SAMPLE_DATA, USE_RSS, ...common } = baseResult.data;

  // モックルート（X API 不要・RSS 不要）
  if (USE_SAMPLE_DATA) {
    return { ...common, USE_SAMPLE_DATA: true, USE_RSS };
  }

  // RSS ルート（X API 不要）
  if (USE_RSS) {
    return { ...common, USE_SAMPLE_DATA: false, USE_RSS: true };
  }

  // X API ルート
  const xResult = xSchema.safeParse(process.env);
  if (!xResult.success) {
    reportAndExit(
      "X API の環境変数が揃っていません。" +
      "X API を使わない場合は USE_RSS=true（RSSフィード）または USE_SAMPLE_DATA=true（モック）を指定してください。" +
      "X API を使う場合は X_CONSUMER_KEY / X_CONSUMER_SECRET / X_ACCESS_TOKEN / X_ACCESS_TOKEN_SECRET の4つが必須です",
      xResult.error,
    );
  }

  return { ...common, USE_SAMPLE_DATA: false, USE_RSS: false, ...xResult.data };
}

function reportAndExit(title: string, error: z.ZodError): never {
  const missing = error.issues
    .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
    .join("\n");
  console.error(`[CONFIG] ${title}:\n${missing}`);
  process.exit(1);
}
