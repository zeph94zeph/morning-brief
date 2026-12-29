// アプリの設定ファイル config.json だけを書き出す（npm run app-config）。
// 毎朝の配信でも書き出すが、Publish App ワークフローは配信を待たずに公開するため、これを使う。
import { writeAppConfig } from "./delivery/reader.js";
import { settings } from "./settings.js";

await writeAppConfig(settings);
