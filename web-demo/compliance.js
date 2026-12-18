/** 简易合规词库（示例，可按业务扩展） */
window.WenanCompliance = (() => {
  const RISK_WORDS = [
    "根治",
    "治愈",
    "药到病除",
    "100%有效",
    "百分百有效",
    "国家级",
    "最高级",
    "第一",
    "唯一",
    "特效",
    "祖传",
    "医疗器械认证",
    "无副作用",
    "立即见效",
    "永久",
    "纯天然无添加",
    "替代药物",
    "抗癌",
    "减肥药",
  ];

  function scan(text) {
    const raw = String(text || "");
    const hits = [];
    for (const w of RISK_WORDS) {
      if (raw.includes(w)) hits.push(w);
    }
    return {
      ok: hits.length === 0,
      hits: [...new Set(hits)],
    };
  }

  function countChars(text) {
    return Array.from(String(text || "").replace(/\s+/g, "")).length;
  }

  function titleAdvice(len) {
    if (len <= 0) return "";
    if (len < 12) return "标题偏短，可加强钩子";
    if (len > 30) return "标题偏长，小红书建议精简到约 20 字内";
    return "标题长度合适";
  }

  return { RISK_WORDS, scan, countChars, titleAdvice };
})();
