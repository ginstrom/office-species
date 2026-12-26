# Office Species devlog 1 · Why I forked Munder Difflin

The post gets into the decision to maintain a fork. The video follows one job on a Mac from the request to the working program. Both come back to the same question. If I walk away for a cup of coffee, how do I know what happened while I was gone?

## Blog post · Why I forked Munder Difflin

Aim for 700–900 words. Open with the family story, before the first screenshot.

> I showed my son [Munder Difflin](https://github.com/HarnessMD/munder-difflin) because I thought it was cool. You get a little office where you can watch your AI coding agents go about their business.
>
> My son started using it to get work done.
>
> He ran into a few annoyances. Mac support was limited, he didn’t get much feedback about what the agents were doing, and it was hard to run the office from his phone.
>
> Now, I could see myself sending a pull request to improve Mac support. I had a little more trouble picturing the pull request where I explained why the office should be in Japanese and the boss should be a bear.

### 1. How much of this belongs upstream?

Give Chaitanya Giri and the Munder Difflin contributors credit for the office idea and for the terminals, mailboxes, task board and safety checks that Office Species uses. A Mac fix could help both projects. Making Japanese the default and deciding how much setup to take out of the user’s hands are decisions the upstream maintainers would have to live with.

> I think we’re getting to the point with agentic coding where just about anybody can have software that works exactly the way they want it to. I’m interested in finding out how well that works when I’m the one who has to keep the software running.

Give the cost a paragraph. I still want their improvements. I [import a filtered copy](https://github.com/ginstrom/office-species/blob/main/UPSTREAM.md) and merge changes from it. Their art license didn’t let me redistribute the tiles, so I needed my own office furniture, too.

### 2. When do you play the fanfare?

Use the job recorded for the video. Put the [office floor](../media/office-floor.png) here. Point out what a worker has actually picked up. A worker finishing the code is interesting, especially if somebody else is still testing it. Celebrating at that point would be a little premature.

Capture the finale and the results card from the same run. Use the [existing finale](../media/finale.png) as a framing reference. If I’m watching, I get the joke. If I’ve gone for coffee, I want to know where the file is. Show the file and what happened when I ran it.

For readers who write software, link to [the code that decides when to celebrate](https://github.com/ginstrom/office-species/blob/main/src/shared/jobEndings.ts). A question or a blocked job gets a card. Delivery can trigger the finale. Two jobs delivered together get one celebration and two cards. Turning off the theatrics keeps the cards.

### 3. What I still want

Show one Japanese line alongside its English equivalent from the same scene. Give the [souvenir shelf](../media/souvenirs.png) a sentence. Then separate what’s here from what I want to try next.

> I’d like to give the bear a job on my Mac, go out, and answer a question from my phone without having to go home first. That part’s still on my list.
>
> I’d also like to see how much of the setup I can get rid of as the models get better. For instance, if I’ve told the bear what I want written and how I’ll check it, how much do I need to tell him about staffing?

Close with the links and one question.

> You can [get the source on GitHub](https://github.com/ginstrom/office-species) or [sign up on the Office Species website](https://officespecies.com/?lang=en) to hear when the beta’s ready.
>
> If you could run your coding agents from your phone, what’s the first thing you’d want to be able to do?

## YouTube · Munder Difflinをフォークして、AIエージェントの上司をクマにした【リストラ・ワン 開発日記 #1】

**Thumbnail** — ランバーグマ and two workers under 「もう終わった？」.

[Recording script · 39 Japanese takes](01-narration.md) · [Local recording booth](../../.agents/skills/narration-booth/references/recording.md)

**Voice** — Narrate in Japanese yourself. Keep the generated voices for the animals and leave room for them to speak. Record a thought or two per take over the screen recording. Keep the UI, prompt and captions in Japanese. Check the captions against the final audio, especially the names. The lines below are cues for a five-minute walkthrough. Let the recorded run supply the details.

### 0:00–0:45 · 息子に見せてみたら

Open on the bear assigning work. Let him speak first. Cut to the [official Munder Difflin Classic screenshot](https://github.com/HarnessMD/munder-difflin/blob/main/docs/screenshots/classic/floor.png).

> このクマ、うちの会社の上司です。ランバーグマといいます。
>
> そもそものきっかけは、Munder Difflin というアプリを見つけたことです。AIのコーディングエージェントが、オフィスで働いてる様子を眺められるんですよ。これ、面白いなと思って、息子に見せたんです。
>
> そしたら息子が、これで本当に仕事をし始めまして。

Credit Chaitanya Giri and contributors on screen. Keep the original office visible while describing it.

### 0:45–1:40 · どこまでプルリクにするか

> 実際に使ってみると、Macだといろいろ制約がある。今、誰が何をやってるのか、いまひとつわからない。あと、スマホから操作しづらい。
>
> Macで不便なところを直したら、プルリクを出せばいいですよね。でも、「日本語を標準にして、上司をクマにしました」っていうプルリクは、もらったほうも困るだろうなと。
>
> で、フォークして、自分の好きなように作ってみることにしました。それが、この『リストラ・ワン』です。

Show hiring. Mention what came from upstream, including the terminals and task board.

### 1:40–2:40 · クマに仕事を頼んでみる

Show ミル豚 and トムガエル in the worker picker. Hold the Japanese prompt on screen and highlight the request for separate workers before the handoff.

> 作業時間を合計する Node.js のツールを作ってください。
> 例：1h20m 55m → 2時間15分
> ファイル名は minutes.mjs。外部パッケージは使わないでください。
> 実装とテストは別の人に頼んでください。
> 入力がおかしい場合もテストしてください。
> ファイルの場所とテストの実行方法も教えてください。

Follow a banner into the worker’s terminal. Describe who actually took each task. Keep any question or approval that changed the outcome.

### 2:40–3:30 · もう終わった？

Pause when the first worker finishes. Adapt the example to the order things happened.

> たとえば、プログラムを書き終わっても、まだテスト中だったら、ここでファンファーレが鳴るとちょっと困りますよね。

Show the delivery check in [jobEndings.ts](../../src/shared/jobEndings.ts). Let the finale play on delivery. Return to the card.

> で、コーヒーをいれに行ってる間に、せっかくのファンファーレを聞き逃したらどうなるか。ここに結果が残ります。

### 3:30–4:20 · 自分でも試してみる

> じゃあ、ちゃんと動くかどうか。45分と40分と35分。ちょうど2時間になるはずです。

Run `node minutes.mjs 45m 40m 35m`. Show the actual output. Keep any failure and fix. Capture the banner, finale, card and terminal output for the English post from this run.

### 4:20–5:10 · 次に作りたいもの

Click a souvenir and let the animal comment. Return to the original request.

> AIにコードを書いてもらえるようになって、誰でも自分の使いたいソフトを、自分の好きなように作れる時代が来つつあるんじゃないかと思うんです。
>
> さっきは僕が、実装とテストを別の人に頼んでくれって言いましたよね。最近のモデルなら、そういう段取りもどこまで任せられるのか、試してみたいです。最初にあれこれ設定する手間も減らしたいですし。
>
> あとは、外出先でクマから質問が来たら、スマホで返事ができるようにしたいですね。皆さんだったら、スマホからまず何ができるとうれしいですか？
>
> GitHubと公式サイトのリンクは概要欄に載せておきます。

### YouTube description

AIにプログラムを書いてもらっている間、そのAIがオフィスで働く様子を眺められる。そんなアプリを見つけて息子に見せたら、本当に仕事に使い始めました。

当時はMacで使うのに制約があって、誰が何をやっているのかもわかりづらい。スマホからの操作も難しい。じゃあ、ちょっと直してみようか。そうこうするうちに、フォークして、上司をクマにしていました。

『リストラ・ワン』（Office Species）の開発日記、第1回です。ランバーグマに小さなプログラムを頼んでみます。書く人とテストする人は別々。さて、どの時点でファンファーレを鳴らせばいいでしょう？

仕事の受け渡しは、実際のアプリでエージェントの動きを再現したデモです。スマホからの操作はこれから作りたい機能です。

リストラ・ワン 公式サイト（ベータ版のお知らせ） https://officespecies.com/?lang=ja

ソースコード https://github.com/ginstrom/office-species

フォーク元の Munder Difflin（Chaitanya Giri さんほか）

公式サイト https://munderdiffl.in/

GitHub https://github.com/HarnessMD/munder-difflin

動画内の Munder Difflin の画面は、公式リポジトリに掲載されているスクリーンショットです。
https://github.com/HarnessMD/munder-difflin/blob/main/docs/screenshots/classic/floor.png

00:00 息子に見せてみたら
0:56 どこまでプルリクにするか
2:00 クマに仕事を頼む
2:57 いつ鳴らす？
3:54 自分でも試してみる
4:29 次に作りたいもの
