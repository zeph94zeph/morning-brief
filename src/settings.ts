export interface RssFeed {
  /** Slack / Gemini に渡す表示名 */
  name: string;
  /** RSS フィード URL */
  url: string;
  /**
   * 媒体名。出典の表示と「何社が報じたか」の数え方に使う。
   * 同じ媒体のフィードには同じ名前を付ける（例: 「NHK 政治」「NHK 経済」はどちらも "NHK"）。省略すると name を使う
   */
  outlet?: string;
  /** ポータルの編集部が選んだ注目記事のフィードなら true。話題の大きさの目安にする */
  editorPicks?: boolean;
  /**
   * AI 専門のフィードなら true。schedule.aiLookbackHours 前までの記事を集め、
   * AIニュースが足りない日の選び足しにも使う
   */
  ai?: boolean;
}

/** カテゴリごとに配信する件数 */
export interface ItemsPerCategory {
  world_news: number;
  political_economic_news: number;
  ai_news: number;
  entertainment_news: number;
  sports_news: number;
}

export interface ToolAdvisorSettings {
  enabled: boolean;
  maxRecommendations: number;
  watchedTools: string[];
  discovery: { enabled: boolean; description: string };
  userProfile: { primaryUseCases: string[]; constraints: string[] };
}

export type ClaudeEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface Settings {
  schedule: {
    lookbackHours: number;
    /** AI 専門のフィード（rss.feeds の ai: true）だけ、何時間前までの記事を集めるか */
    aiLookbackHours: number;
    maxTweets: number;
  };
  urlContent: {
    enabled: boolean;
    /** 分析の前に本文を取っておく URL の上限（Claude と、以前の方式の Gemini 用）。Jina の無料枠と入力コストを守るための安全弁 */
    maxUrls: number;
    /** 2段階分析（analysis.twoStage）で、選んだニュースの本文を取りに行く記事数の上限 */
    maxSelectedBodies: number;
    /** 2段階分析で、1つのニュースにつき本文を読む記事の数 */
    bodiesPerStory: number;
    /** 2段階分析で、1記事の本文のうち文章づくりに渡す文字数 */
    maxBodyChars: number;
    timeoutMs: number;
    parallelism: number;
    maxSummaryChars: number;
    inputCharsMultiplier: number;
  };
  /** 分析エンジン（Claude）。Gemini は claude.enabled=false にしたときだけ使う代替案 */
  claude: {
    /**
     * true: Claude だけで分析する。失敗した日は記事の見出しだけの簡易版になる（Gemini には切り替えない）
     * false: 代替案の Gemini で分析する（Claude のクレジットが切れたときなど。GEMINI_API_KEY が要る）
     */
    enabled: boolean;
    model: string;
    /** 考える深さ。low / medium / high / xhigh / max。上げるほど精度もコストも上がる */
    effort: ClaudeEffort;
    /** 調査メモを JSON に整える2段階目の effort。材料は揃っているので軽めでよい */
    formatEffort: ClaudeEffort;
    /** 1記事あたり Claude に渡す本文の上限文字数。コストの安全弁 */
    maxArticleChars: number;
    /** 裏取り・追加取材のウェブ検索回数の上限（1回 約$0.01 + 読んだ分のトークン代）。0 で検索しない */
    maxWebSearches: number;
    /** ログに概算費用を出すための単価（USD）。model を変えたらここも合わせる */
    pricing: {
      inputPerMTok: number;
      cacheWritePerMTok: number;
      cacheReadPerMTok: number;
      outputPerMTok: number;
      perWebSearch: number;
    };
  };
  /** Gemini 設定。代替案（claude.enabled=false）のときだけ使う */
  analysis: {
    urlSummaryModel: string;
    trendAnalysisModel: string;
    /**
     * true: 見出しでニュースを選んでから、選んだ記事の本文を読んで書く（2段階）。
     * false: 以前の方式。先に決めた記事だけ本文を読み、全記事を一度に渡して選ぶ・書くを同時にする
     */
    twoStage: boolean;
    /** 1つのニュースに付ける出典の数（別々の媒体から選ぶ） */
    sourcesPerItem: number;
    /** trendAnalysisModel が混雑（503）で続けて失敗したときに試す予備モデル。空文字なら使わない */
    fallbackModel: string;
    /** 本命が何回続けて失敗したら予備モデルを試すか */
    switchToFallbackAfter: number;
    /** 同じく、2段階分析の「選ぶ」段階での回数。選ぶ段階は予備モデルだと質が落ちるので、本命を長めに待つ */
    switchToFallbackAfterWhenSelecting: number;
    temperature: number;
    maxGeminiAttempts: number;
    geminiRetryDelayMs: number;
  };
  /** USE_RSS=true のときに使うフィード一覧。自由に追加・削除できる */
  rss: {
    feeds: RssFeed[];
  };
  toolAdvisor: ToolAdvisorSettings;
  /** 配信文の長さ */
  brief: {
    /** カテゴリごとの件数。AIニュースは、この件数に届くまで選び足す */
    itemsPerCategory: ItemsPerCategory;
    /** 1ニュースあたりの詳細の項目数（1〜2） */
    detailsPerItem: number;
    /** 詳細1項目あたりの目安文字数 */
    charsPerDetail: number;
  };
  /** スマホで読み上げるページ（GitHub Pages） */
  /** 前回の配信と同じ話題を繰り返さないための設定（Gemini の2段階分析で使う） */
  previousBrief: {
    enabled: boolean;
    /** これより新しい配信は「前回」とみなさない（同じ朝にやり直したとき、今朝の分を外してしまわないため） */
    minAgeHours: number;
    /** これより古い配信は使わない（何日も配信が止まっていたとき） */
    maxAgeHours: number;
    timeoutMs: number;
  };
  /** 届け方 */
  delivery: {
    /**
     * fallback: アプリの通知を受け取る端末（PUSH_TARGETS）が登録されていれば、LINE には送らない。
     *           登録が無い・通知に失敗した日だけ LINE で届ける
     * always:   アプリの通知とは別に、LINE にも毎朝送る
     */
    line: "fallback" | "always";
    push: {
      /** 端末が圏外・電源オフのとき、通知を何時間まで預かってもらうか */
      ttlHours: number;
      timeoutMs: number;
      /** 通知の中継サービス（Google・Apple など）に伝える送り主の連絡先。URL か mailto: */
      contact: string;
    };
  };
  reader: {
    /** アプリ（読み上げページ）の URL。LINE の冒頭にも載せる。空にすると載せない */
    url: string;
    /** アプリの「今日」の右上に出す、ほかのページへのリンク */
    links: { name: string; url: string }[];
    /** このリポジトリ。アプリの「設定」から通知の登録画面を開くのに使う */
    repoUrl: string;
    /** アプリの「過去」に残す日数 */
    archiveDays: number;
    archiveAttempts: number;
    archiveTimeoutMs: number;
    archiveRetryDelayMs: number;
    /** 当日分の brief.json を書き出すフォルダ（ワークフローがここをページとして公開する） */
    outputDir: string;
    /**
     * 要約を音声ファイル（MP3）にする。画面を消してもバックグラウンドで再生できる。
     * 失敗してもページは端末の読み上げ機能で動き、配信は止まらない
     */
    tts: {
      enabled: boolean;
      /** Gemini の音声合成モデル（GEMINI_API_KEY を使う） */
      model: string;
      /** 声の種類（Gemini の既定の声の名前） */
      voice: string;
      /** 1回の音声合成に渡す最大文字数。長い文章は分けて作ってつなげる */
      maxCharsPerRequest: number;
    };
  };
}

export const settings: Settings = {
  schedule: {
    lookbackHours: 24,
    // 週末や年末は AI 専門の媒体の新着がほとんど無く、24時間分だけだと AIニュースが1件の日があった
    // （2026-12-28 実測）。ほかの分野は24時間で十分に集まる
    aiLookbackHours: 72,
    maxTweets: 500,
  },
  urlContent: {
    enabled: true,
    // 分析の前に本文を取っておく記事数（以前の方式の Gemini と Claude 用）。ソースごとに新しい順で1件ずつ順番に選ぶ。
    // 以前の方式の Gemini は1件ごとに Gemini Flash で要約するので、無料枠の回数制限に収まるよう12件にしている
    // （Claude に戻すなら36件が目安）
    maxUrls: 12,
    // 2段階分析で本文を取りに行く記事数の上限。
    // 「選んだニュース13件 × bodiesPerStory ＋ AIツールの材料6件」が最大なので36件あれば足りる
    maxSelectedBodies: 36,
    bodiesPerStory: 2,
    maxBodyChars: 4000,
    timeoutMs: 10_000,
    // 本文は媒体のサイトから直接取り、取れなかったものだけ Jina Reader に頼む。
    // Jina は鍵なしだと1分あたりの回数が限られるので、同時に取りに行く数は控えめにする
    parallelism: 6,
    maxSummaryChars: 200,
    inputCharsMultiplier: 20,
  },
  claude: {
    // 2026-11-20 に無料クレジットが切れるため、無料の Gemini（代替案）で運用中。Claude に戻すなら true
    enabled: false,
    // Opus 5.5 だと1日 約$1.5〜2。Sonnet 5.5 は約半分。品質を見て戻す場合は "claude-opus-5-5" と pricing を戻す
    model: "claude-sonnet-5-5",
    effort: "high",
    formatEffort: "medium",
    maxArticleChars: 8000,
    maxWebSearches: 10,
    // claude-sonnet-5-5 の単価（2026年11月時点）。キャッシュ書込は5分保持の料金
    // （Opus 5.5 は 入力4 / 書込5 / 読込0.2 / 出力20）
    pricing: {
      inputPerMTok: 2,
      cacheWritePerMTok: 2.5,
      cacheReadPerMTok: 0.2,
      outputPerMTok: 10,
      perWebSearch: 0.01,
    },
  },
  analysis: {
    urlSummaryModel: "gemini-2.5-flash",
    trendAnalysisModel: "gemini-2.5-flash",
    twoStage: true,
    sourcesPerItem: 2,
    // 朝は gemini-2.5-flash が混雑（503）しやすく、待ち直しで最大5分かかっていた（2026-12 実測）。
    // 2回続けて失敗したら、待たずに別モデルを試す
    fallbackModel: "gemini-2.5-flash-lite",
    switchToFallbackAfter: 2,
    // ニュースを選ぶ段階だけは3回まで本命を待つ（待ち時間は最大で 30秒 + 60秒）。
    // 予備モデルが選ぶと、大きなニュース（予算案など）を落とし、カテゴリの決まりも守らなかった（2026-12-23 試運転）
    switchToFallbackAfterWhenSelecting: 3,
    temperature: 0,
    maxGeminiAttempts: 6,
    geminiRetryDelayMs: 30_000,
  },
  brief: {
    itemsPerCategory: {
      world_news: 3,
      political_economic_news: 3,
      ai_news: 3,
      entertainment_news: 2,
      sports_news: 2,
    },
    detailsPerItem: 1,
    charsPerDetail: 100,
  },
  // 前回の配信は、公開中の読み上げページ（reader.url の brief.json）から読む。
  // 前回出典にした記事は候補から外し、同じ話題は新しい展開があるときだけ選ばせる
  previousBrief: {
    enabled: true,
    minAgeHours: 6,
    maxAgeHours: 48,
    timeoutMs: 10_000,
  },
  delivery: {
    line: "fallback",
    push: {
      ttlHours: 12,
      timeoutMs: 15_000,
      contact: "https://github.com/zeph94zeph/morning-brief",
    },
  },
  reader: {
    links: [{ name: "ニュースラジオ", url: "https://newsradio.pages.dev/" }],
    repoUrl: "https://github.com/zeph94zeph/morning-brief",
    archiveDays: 30,
    archiveAttempts: 3,
    archiveTimeoutMs: 15_000,
    archiveRetryDelayMs: 3_000,
    // openExternalBrowser=1 で LINE 内ブラウザではなく Chrome などで開く（LINE 内ブラウザは読み上げ不可）
    url: "https://zeph94zeph.github.io/morning-brief/?openExternalBrowser=1",
    outputDir: "site",
    tts: {
      enabled: true,
      model: "gemini-2.5-flash-preview-tts",
      voice: "Kore",
      maxCharsPerRequest: 1500,
    },
  },
  toolAdvisor: {
    enabled: true,
    // 具体的な動きがあったツールだけを載せる。5件だと中身のない項目で埋まりがちだった
    maxRecommendations: 3,
    watchedTools: [
      "Codex",
      "Claude Code",
      "Gemini",
      "Antigravity",
      "Gemini SPARK",
      "Cursor",
      "GitHub Copilot",
      "Perplexity",
      "Grok / X AI",
    ],
    discovery: {
      enabled: true,
      description: "業務自動化・コード修正・資料作成・AIニュース収集に役立つ新しいAIツールや重要アップデートを拾う",
    },
    userProfile: {
      primaryUseCases: [
        "コード修正",
        "GitHub Actions修復",
        "業務自動化",
        "AIニュース収集",
        "LINE/Slack配信",
        "資料作成",
      ],
      constraints: [
        "日本語で判断したい",
        "安定性重視",
        "無料枠優先。ただし重要用途では有料化も検討",
      ],
    },
  },
  rss: {
    feeds: [
      // outlet は媒体名（出典の表示と「何社が報じたか」の数え方に使う）。
      // editorPicks は Yahoo!ニュースのトピックス（編集部が選んだ注目記事）。話題の大きさの目安になる
      // ── 主要ニュース（分野を問わず、いま大きく扱われている話題） ──────────
      { name: "Yahoo!ニュース 主要", url: "https://news.yahoo.co.jp/rss/topics/top-picks.xml", outlet: "Yahoo!ニュース", editorPicks: true },
      // ── 日本の政治・経済 ─────────────────────────────────
      { name: "NHK 政治",       url: "https://news.web.nhk/n-data/conf/na/rss/cat4.xml", outlet: "NHK" },
      { name: "NHK 経済",       url: "https://news.web.nhk/n-data/conf/na/rss/cat5.xml", outlet: "NHK" },
      { name: "東洋経済",        url: "https://toyokeizai.net/list/feed/rss" },
      { name: "Yahoo!ニュース 国内", url: "https://news.yahoo.co.jp/rss/topics/domestic.xml", outlet: "Yahoo!ニュース", editorPicks: true },
      { name: "Yahoo!ニュース 経済", url: "https://news.yahoo.co.jp/rss/topics/business.xml", outlet: "Yahoo!ニュース", editorPicks: true },
      // ── 世界のニュース ────────────────────────────────
      { name: "BBC Japan",        url: "https://feeds.bbci.co.uk/japanese/rss.xml", outlet: "BBC" },
      { name: "時事通信",          url: "https://www.jiji.com/rss/ranking.rdf" },
      { name: "CNN Japan",        url: "https://feeds.cnn.co.jp/cnn/rss", outlet: "CNN" },
      { name: "NHK 国際",          url: "https://news.web.nhk/n-data/conf/na/rss/cat6.xml", outlet: "NHK" },
      { name: "Yahoo!ニュース 国際", url: "https://news.yahoo.co.jp/rss/topics/world.xml", outlet: "Yahoo!ニュース", editorPicks: true },
      // ── エンタメ（世間の話題） ────────────────────────────────
      { name: "Yahoo!ニュース エンタメ", url: "https://news.yahoo.co.jp/rss/topics/entertainment.xml", outlet: "Yahoo!ニュース", editorPicks: true },
      { name: "Yahoo!ニュース エンタメ全般", url: "https://news.yahoo.co.jp/rss/categories/entertainment.xml", outlet: "Yahoo!ニュース" },
      { name: "日刊スポーツ 芸能",  url: "https://www.nikkansports.com/entertainment/atom.xml", outlet: "日刊スポーツ" },
      // ── スポーツ ──────────────────────────────────────────
      // 「日刊スポーツ 芸能」はエンタメ扱い。名前に「スポーツ」を含むフィードは簡易版でスポーツに入る
      { name: "Yahoo!ニュース スポーツ", url: "https://news.yahoo.co.jp/rss/topics/sports.xml", outlet: "Yahoo!ニュース", editorPicks: true },
      { name: "Yahoo!ニュース スポーツ全般", url: "https://news.yahoo.co.jp/rss/categories/sports.xml", outlet: "Yahoo!ニュース" },
      { name: "日刊スポーツ 野球",  url: "https://www.nikkansports.com/baseball/atom.xml", outlet: "日刊スポーツ" },
      { name: "日刊スポーツ サッカー", url: "https://www.nikkansports.com/soccer/atom.xml", outlet: "日刊スポーツ" },
      // ── AI 専門メディア ──────────────────────────────────────
      { name: "TechCrunch AI",    url: "https://techcrunch.com/category/artificial-intelligence/feed/", outlet: "TechCrunch", ai: true },
      { name: "MIT Tech Review",  url: "https://www.technologyreview.com/feed/", ai: true },
      { name: "The Verge AI",     url: "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml", outlet: "The Verge", ai: true },
      { name: "Ars Technica AI",  url: "https://arstechnica.com/ai/feed/", outlet: "Ars Technica", ai: true },
      { name: "The Decoder",      url: "https://the-decoder.com/feed/", ai: true },
      { name: "WIRED AI",         url: "https://www.wired.com/feed/tag/ai/latest/rss", outlet: "WIRED", ai: true },
      { name: "The Guardian AI",  url: "https://www.theguardian.com/technology/artificialintelligenceai/rss", outlet: "The Guardian", ai: true },
      { name: "AI Watch",         url: "https://ai.watch.impress.co.jp/data/rss/1.0/aiw/feed.rdf", ai: true },
      { name: "ITmedia AI+",      url: "https://rss.itmedia.co.jp/rss/2.0/aiplus.xml", outlet: "ITmedia", ai: true },
      { name: "Publickey",        url: "https://www.publickey1.jp/atom.xml" },
      { name: "Yahoo!ニュース IT", url: "https://news.yahoo.co.jp/rss/topics/it.xml", outlet: "Yahoo!ニュース", editorPicks: true },
      // ── 公式ブログ ───────────────────────────────────────────
      { name: "OpenAI Blog",      url: "https://openai.com/news/rss.xml", outlet: "OpenAI", ai: true },
      { name: "Google Research",   url: "https://research.google/blog/rss/", ai: true },
      { name: "Hugging Face",     url: "https://huggingface.co/blog/feed.xml", ai: true },
      { name: "Google DeepMind",  url: "https://deepmind.google/blog/rss.xml", ai: true },
    ],
  },
  
};
