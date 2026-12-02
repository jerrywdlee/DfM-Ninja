---
id: holidayNotice
title: 休業案内 - 年末年始
version: 1.0.1
---
------------------------------------------------------
年末年始のサポート窓口休業のお知らせ
------------------------------------------------------
【休業日】
{%= locals.holidayStart %} から {%= locals.holidayEnd %} まで
翌年の通常サポート開始は、{%= locals.holidayResume %} 9:00 からとなります。

【休業する窓口】
- 法人向けサポートサービス (ユニファイド/プレミア/プロフェッショナル サポート)
{%= locals.settings?.UrlList[3] || '' %}
{%= locals.settings?.UrlList[4] || '' %}
{%= locals.settings?.UrlList[5] || '' %}

- クラウド ビジネス相談センター
{%= locals.settings?.UrlList[6] || '' %}
 
- Azure (Basic/Developer/Standard/Professional Direct) サポート
{%= locals.settings?.UrlList[7] || '' %}
 
24 時間サポートのご契約をお持ちのお客様につきましては、上記休業日もサーバー ダウンなどの危機的状況からの回避を目的とした案件 (深刻度 A) に関して対応をさせていただきます。

休業予定のお知らせは、{%= locals.settings?.UrlList[8] || '' %} でもご確認いただけます。
