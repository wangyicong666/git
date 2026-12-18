(() => {
  // 社交平台种草：输入商品 → 标题 → 正文 → 可发小红书/抖音
  const NODES = [
    { id: "intake", name: "输入商品" },
    { id: "topic", name: "选题策划" },
    { id: "title", name: "发布标题" },
    { id: "content", name: "发布正文" },
    { id: "export", name: "一键成稿" },
  ];

  const AXIS = [
    { id: "review", label: "真实测评向" },
    { id: "seed", label: "生活种草向" },
    { id: "convert", label: "转化带货向" },
  ];

  const STORAGE_KEY = "gaoxu-social-demo-v2";
  const LAST_ID_KEY = "gaoxu-social-demo-last-id";
  const AUTH_TOKEN_KEY = "wenan-auth-token";
  const AUTH_USER_KEY = "wenan-auth-user";

  /** @type {any} */
  let project = null;
  /** @type {string | null} */
  let pendingRollbackTo = null;
  /** @type {boolean} */
  let autoGenInFlight = false;
  /** @type {number} */
  let lastGenerateAt = 0;
  /** @type {{ id: number, username: string } | null} */
  let authUser = null;
  /** @type {boolean} */
  let authModeRegister = false;
  /** @type {any[]} */
  let cloudProjectIndex = [];
  const GENERATE_COOLDOWN_MS = 8000;
  const compliance = window.WenanCompliance || {
    scan: () => ({ ok: true, hits: [] }),
    countChars: (t) => String(t || "").length,
    titleAdvice: () => "",
  };

  const els = {
    stage: document.getElementById("stage"),
    stepList: document.getElementById("stepList"),
    totalTokens: document.getElementById("totalTokens"),
    totalDuration: document.getElementById("totalDuration"),
    projectLabel: document.getElementById("projectLabel"),
    apiStatus: document.getElementById("apiStatus"),
    btnAuth: document.getElementById("btnAuth"),
    btnProjects: document.getElementById("btnProjects"),
    btnTimeline: document.getElementById("btnTimeline"),
    btnExportProject: document.getElementById("btnExportProject"),
    importFile: document.getElementById("importFile"),
    btnReset: document.getElementById("btnReset"),
    projectModal: document.getElementById("projectModal"),
    projectList: document.getElementById("projectList"),
    confirmModal: document.getElementById("confirmModal"),
    confirmTitle: document.getElementById("confirmTitle"),
    confirmBody: document.getElementById("confirmBody"),
    timelineModal: document.getElementById("timelineModal"),
    timelineList: document.getElementById("timelineList"),
    authModal: document.getElementById("authModal"),
    authForm: document.getElementById("authForm"),
    authTitle: document.getElementById("authTitle"),
    authError: document.getElementById("authError"),
    authSubmit: document.getElementById("authSubmit"),
    authSwitch: document.getElementById("authSwitch"),
    authLogout: document.getElementById("authLogout"),
    authClose: document.getElementById("authClose"),
  };

  /** @type {{ ok: boolean, model?: string, detail?: string }} */
  let apiHealth = { ok: false, detail: "未检测" };

  function uid(prefix) {
    return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function emptyNode(nodeId) {
    return {
      nodeId,
      status: "idle",
      candidates: [],
      selectedCandidateId: null,
      lockedResult: null,
      metrics: null,
      history: [],
      lastError: null,
    };
  }

  async function refreshApiHealth() {
    if (!els.apiStatus) return;
    els.apiStatus.className = "api-status is-checking";
    els.apiStatus.textContent = "检测中…";
    try {
      const resp = await fetch("/api/health", { cache: "no-store" });
      const data = await resp.json();
      if (data.ok && data.configured) {
        apiHealth = { ok: true, model: data.model || "model" };
        els.apiStatus.className = "api-status is-ok";
        els.apiStatus.textContent = data.model || "已连接";
      } else {
        apiHealth = { ok: false, detail: "配置不完整" };
        els.apiStatus.className = "api-status is-bad";
        els.apiStatus.textContent = "未配置完整";
      }
    } catch {
      apiHealth = { ok: false, detail: "服务未启动" };
      els.apiStatus.className = "api-status is-bad";
      els.apiStatus.textContent = "服务未启动";
    }
  }

  function createProject(seed = {}) {
    const nodes = {};
    for (const n of NODES) nodes[n.id] = emptyNode(n.id);
    return {
      projectId: uid("proj"),
      createdAt: nowIso(),
      updatedAt: nowIso(),
      title: seed.productName || "未命名商品",
      brief: null,
      currentNode: "intake",
      nodes,
      totals: { inputTokens: 0, outputTokens: 0, totalTokens: 0, durationMs: 0 },
      eventLog: [{ type: "create", at: nowIso() }],
    };
  }

  function loadIndex() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    } catch {
      return {};
    }
  }

  function getAuthToken() {
    return localStorage.getItem(AUTH_TOKEN_KEY) || "";
  }

  function setAuthSession(token, user) {
    if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
    else localStorage.removeItem(AUTH_TOKEN_KEY);
    if (user) {
      authUser = user;
      localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
    } else {
      authUser = null;
      localStorage.removeItem(AUTH_USER_KEY);
    }
    updateAuthButton();
  }

  function updateAuthButton() {
    if (!els.btnAuth) return;
    els.btnAuth.textContent = authUser ? `账号 · ${authUser.username}` : "未登录";
  }

  async function apiFetch(path, options = {}) {
    const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(path, { ...options, headers });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(data.error || `HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  async function cloudSaveProject(p) {
    if (!authUser || !p) return;
    await apiFetch("/api/projects", {
      method: "POST",
      body: JSON.stringify({ project: p }),
    });
  }

  async function cloudListProjects() {
    const data = await apiFetch("/api/projects");
    cloudProjectIndex = data.projects || [];
    return cloudProjectIndex;
  }

  async function cloudLoadProject(projectId) {
    const data = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}`);
    return data.project;
  }

  async function cloudDeleteProject(projectId) {
    await apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });
  }

  function saveProject() {
    if (!project) return;
    project.updatedAt = nowIso();
    const index = loadIndex();
    index[project.projectId] = project;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(index));
    localStorage.setItem(LAST_ID_KEY, project.projectId);
    if (authUser) {
      cloudSaveProject(project).catch((err) => {
        console.warn("云端同步失败", err);
      });
    }
  }

  function listLocalProjects() {
    const index = loadIndex();
    return Object.values(index).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  async function listProjectsForUi() {
    if (authUser) {
      try {
        return await cloudListProjects();
      } catch (err) {
        console.warn(err);
        return listLocalProjects().map((p) => ({
          projectId: p.projectId,
          title: p.title,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          _localOnly: true,
        }));
      }
    }
    return listLocalProjects().map((p) => ({
      projectId: p.projectId,
      title: p.title,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      _localOnly: true,
    }));
  }

  async function migrateLocalToCloud() {
    if (!authUser) return;
    const locals = listLocalProjects();
    for (const p of locals) {
      try {
        await cloudSaveProject(p);
      } catch (err) {
        console.warn("迁移失败", p.projectId, err);
      }
    }
  }

  function nodeIndex(id) {
    return NODES.findIndex((n) => n.id === id);
  }

  function formatDuration(ms) {
    return `${(ms / 1000).toFixed(1)}s`;
  }

  function platformLabel(brief) {
    const p = brief?.platforms || [];
    if (!p.length) return "未选平台";
    return p.join(" · ");
  }

  function updateTopbar() {
    if (!project) {
      els.totalTokens.textContent = "0";
      els.totalDuration.textContent = "0.0s";
      els.projectLabel.textContent = "未创建";
      return;
    }
    els.totalTokens.textContent = String(project.totals.totalTokens);
    els.totalDuration.textContent = formatDuration(project.totals.durationMs);
    els.projectLabel.textContent = project.title || "未命名";
  }

  function renderSteps() {
    els.stepList.innerHTML = "";
    if (!project) return;

    for (const n of NODES) {
      const run = project.nodes[n.id];
      const idx = nodeIndex(n.id);
      const curIdx = nodeIndex(project.currentNode);
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "step-btn";
      if (n.id === project.currentNode) btn.classList.add("is-current");
      if (run.status === "confirmed") btn.classList.add("is-done");

      const reachable = idx <= curIdx || run.status === "confirmed";
      btn.disabled = !reachable;

      let stateText = "未开始";
      if (run.status === "generating") stateText = "生成中";
      else if (run.status === "awaiting_choice") stateText = "待选择";
      else if (run.status === "confirmed") stateText = "已确认";
      else if (run.status === "voided") stateText = "已作废";
      else if (n.id === project.currentNode) stateText = "进行中";

      btn.innerHTML = `
        <span class="step-index">${String(idx + 1).padStart(2, "0")}</span>
        <span class="step-name">${n.name}</span>
        <span class="step-state">${stateText}</span>
      `;

      btn.addEventListener("click", () => {
        if (n.id === project.currentNode) return;
        if (run.status !== "confirmed" && idx >= curIdx) return;
        reviewNode(n.id);
      });

      li.appendChild(btn);
      els.stepList.appendChild(li);
    }
  }

  function reviewNode(nodeId) {
    const run = project.nodes[nodeId];
    const rounds = run.history?.length ? run.history : run.metrics ? [run] : [];
    const sum = key => rounds.reduce((n, r) => n + Number(r.metrics?.[key] || 0), 0);
    const modal = document.createElement("dialog");
    modal.className = "modal node-review";
    modal.setAttribute("aria-labelledby", "reviewTitle");
    const b = project.brief || {};
    const result = nodeId === "intake"
      ? [["商品",b.productName],["场景",b.scene],["规格与依据",b.facts],["限制",b.limits],
         ["受众",b.audience],["卖点",b.highlight],["语气",b.tone],["平台",b.platforms?.join("、")]]
          .filter(([,v]) => v).map(([k,v]) => k + "：" + v).join("\n")
      : run.lockedResult?.content || "此项目未记录该节点的内容";
    const stats = rounds.length
      ? `共 ${rounds.length} 轮 · ${formatDuration(sum("durationMs"))} · ${sum("totalTokens")} Token（输入 ${sum("inputTokens")} / 输出 ${sum("outputTokens")}）`
      : nodeId === "intake" ? "手动录入 · 未调用模型" : "暂无生成记录";
    modal.innerHTML = `<section class="modal-card">
      <h2 id="reviewTitle">${NODES[nodeIndex(nodeId)].name} · 只读回顾</h2>
      <p>${stats}</p>
      <div class="review-scroll">
        <strong>已确认内容</strong><p>${escapeHtml(result)}</p>
        ${rounds.map(({metrics:m={}, candidates=[]}, i) => `
          <details><summary>第 ${i+1} 轮 · ${formatDuration(m.durationMs || 0)} · ${escapeHtml(m.totalTokens ?? "—")} Token</summary>
          <p>${escapeHtml(m.modelId || "")} · 输入 ${escapeHtml(m.inputTokens ?? "—")} / 输出 ${escapeHtml(m.outputTokens ?? "—")}</p>
          ${candidates.map(c => `<strong>${escapeHtml(c.label)}${c.id === run.lockedResult?.id ? " · 已选原稿" : ""}</strong><p>${escapeHtml(c.content)}</p>`).join("")}
          </details>`).reverse().join("")}
      </div>
      <menu>
        <button class="btn danger" id="redoNode">回滚并重做…</button>
        <button class="btn primary" autofocus>关闭回顾</button>
      </menu></section>`;
    document.body.appendChild(modal);
    modal.onclose = () => modal.remove();
    modal.querySelector(".primary").onclick = () => modal.close();
    modal.querySelector("#redoNode").onclick = () => {
      modal.close();
      askRollback(nodeId);
    };
    modal.showModal();
  }

  function askRollback(nodeId) {
    pendingRollbackTo = nodeId;
    const name = NODES.find((n) => n.id === nodeId)?.name || nodeId;
    els.confirmTitle.textContent = `回滚到「${name}」？`;
    els.confirmBody.textContent = "该节点及之后的候选与确认内容将作废，可重新生成。";
    els.confirmModal.returnValue = "cancel";
    els.confirmModal.showModal();
  }

  function rollbackTo(nodeId) {
    const targetIdx = nodeIndex(nodeId);
    for (const n of NODES) {
      const i = nodeIndex(n.id);
      if (i >= targetIdx) {
        project.nodes[n.id] = emptyNode(n.id);
        if (i > targetIdx) project.nodes[n.id].status = "voided";
      }
    }
    if (nodeId === "intake") {
      // 保留商品资料，方便回滚后修改。
    }
    project.currentNode = nodeId;
    project.nodes[nodeId].status = "idle";
    project.eventLog.push({ type: "rollback", toNode: nodeId, at: nowIso() });
    saveProject();
    render();
  }

  function mockMetrics() {
    const inputTokens = 160 + Math.floor(Math.random() * 200);
    const outputTokens = 220 + Math.floor(Math.random() * 420);
    const durationMs = 1600 + Math.floor(Math.random() * 3800);
    return {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      durationMs,
      modelId: "demo-mock",
      startedAt: nowIso(),
      endedAt: nowIso(),
    };
  }

  function mockCandidates(nodeId, brief, round = 1) {
    const name = brief.productName;
    const crowd = brief.audience || "姐妹们";
    const highlight = brief.highlight || "真实体验";
    const platforms = brief.platforms || ["小红书"];
    const isDouyin = platforms.includes("抖音");
    const isXhs = platforms.includes("小红书");
    const tag = round > 1 ? `（第${round}轮）` : "";

    if (nodeId === "topic") {
      return [
        ["场景切入", brief.scene || "日常使用", "展示具体使用步骤，需要场景图"],
        ["购买决策", "选购时如何判断是否适合自己", "从规格和使用需求出发，需要参数资料"],
        ["疑问解答", "围绕" + (brief.highlight || "商品特点") + "解答常见疑问", "收集真实买家提问，逐项核实"]
      ].map(([label, angle, rationale]) => ({
        id: uid("topic"), axis: "模拟选题", label, rationale,
        content: name + " · " + angle + "（面向" + (brief.audience || "潜在买家") + "）"
      }));
    }
    if (nodeId === "title") {
      const sets = [
        [
          {
            axis: "review",
            label: "方案A · 测评开箱",
            content: isXhs
              ? `用了一周才敢说｜${name} 到底值不值`
              : `测完才懂：${name} 适不适合你`,
            rationale: "真实测评向：先体验再给结论。",
          },
          {
            axis: "seed",
            label: "方案B · 生活种草",
            content: isXhs
              ? `${crowd}请收藏！发现这家 ${name} 有点东西`
              : `今天必须安利：${name}`,
            rationale: "生活种草向：口语、好刷到、好转发。",
          },
          {
            axis: "convert",
            label: "方案C · 转化带货",
            content: isDouyin
              ? `别再瞎买了！${name} 我直接给结论`
              : `后悔没早买的 ${name}｜入手理由只有这几句`,
            rationale: "转化带货向：强结论，推动行动。",
          },
        ],
        [
          {
            axis: "review",
            label: "方案A · 对比测评",
            content: `${name} vs 普通款｜我帮你避坑${tag}`,
            rationale: "对比视角，突出差异。",
          },
          {
            axis: "seed",
            label: "方案B · 场景安利",
            content: `出差党救命｜${name} 真的太懂 ${crowd}`,
            rationale: "场景痛点切入。",
          },
          {
            axis: "convert",
            label: "方案C · 限时种草",
            content: `想要「${highlight}」就看这篇｜${name}`,
            rationale: "卖点前置，方便转化。",
          },
        ],
      ];
      const pack = sets[(round - 1) % sets.length];
      return pack.map((item, i) => ({ id: `title_r${round}_c${i + 1}`, ...item }));
    }

    const contentSets = [
      [
        {
          axis: "review",
          label: "方案A · 测评正文",
          content: isDouyin
            ? `【口播】先说结论：${name} 适合在意「${highlight}」的人。\n1）我怎么用的\n2）和预期差在哪\n3）谁别买\n结尾：评论区扣 1，我把购买要点发你。`
            : `先说缺点再夸，比较真实～\n入手 ${name} 是因为想试试「${highlight}」。\n用下来感受：\n· 适合：${crowd}\n· 注意：别抱过高预期\n· 总结：愿意回购的类型\n#${name.replace(/\s/g, "")} #种草日常`,
          rationale: "真实测评向：结构清楚、可信。",
        },
        {
          axis: "seed",
          label: "方案B · 种草正文",
          content: isDouyin
            ? `【口播】不是广告脸，就是突然被 ${name} 拿捏了。\n场景：通勤/居家随手一用\n情绪：「原来可以这么轻松」\n收尾：你有同类安利也可以丢评论。`
            : `有被 ${name} 治愈到…\n最近状态一般，就想给自己一点小确定。\n亮点其实就一句：${highlight}。\n给 ${crowd}：想低调变精致，可以冲一波。\n#生活碎片 #今日份开心`,
          rationale: "生活种草向：场景+情绪。",
        },
        {
          axis: "convert",
          label: "方案C · 带货正文",
          content: isDouyin
            ? `【口播】想省时间的看这里：${name}。\n核心就一句——${highlight}。\n现在下单记得看活动档；\n链接放在下方，问我尺寸/用法直接评论。`
            : `懒人结论：想要「${highlight}」就看 ${name}。\n适合 ${crowd}，不适合只想看热闹的。\n下单前看清规格；有疑问评论区问我。\n#好物分享 #购物车`,
          rationale: "转化带货向：短、结论强。",
        },
      ],
      [
        {
          axis: "review",
          label: "方案A · 清单测评",
          content: `关于 ${name} 的 3 个真实点${tag}：\n① ${highlight}\n② 适合 ${crowd}\n③ 不适合追求「全能」的人\n写给想认真种草的人。`,
          rationale: "清单体测评，信息密度高。",
        },
        {
          axis: "seed",
          label: "方案B · 故事种草",
          content: `上周差点没用上 ${name}，结果…\n真香点就在「${highlight}」。\n如果你也是 ${crowd}，这篇可以存一下。`,
          rationale: "故事开头，提升完读。",
        },
        {
          axis: "convert",
          label: "方案C · 行动号召",
          content: `别再纠结了：要「${highlight}」就选 ${name}。\n平台：${platforms.join("、")}\n看完直接下单/收藏，评论区可问细节。`,
          rationale: "明确 CTA，推动下一步。",
        },
      ],
    ];
    const pack = contentSets[(round - 1) % contentSets.length];
    return pack.map((item, i) => ({ id: `content_r${round}_c${i + 1}`, ...item }));
  }

  function annotateCandidate(c, nodeId) {
    const chars = compliance.countChars(c.content);
    const risk = compliance.scan(c.content);
    const advice =
      nodeId === "title" ? compliance.titleAdvice(chars) : chars > 800 ? "正文偏长，可考虑拆条发布" : "";
    return { ...c, chars, riskHits: risk.hits, riskOk: risk.ok, advice };
  }

  async function generateDirections(force = false) {
    const nodeId = project.currentNode;
    if (nodeId === "intake" || nodeId === "export") return;
    if (!project.brief) return;

    const run = project.nodes[nodeId];
    if (run.status === "generating") return;

    const now = Date.now();
    if (!force && run.candidates.length && now - lastGenerateAt < GENERATE_COOLDOWN_MS) {
      const waitSec = Math.ceil((GENERATE_COOLDOWN_MS - (now - lastGenerateAt)) / 1000);
      alert(`请稍候 ${waitSec} 秒再重新生成，避免频繁消耗 Token。`);
      return;
    }

    run.status = "generating";
    run.selectedCandidateId = null;
    run.lastError = null;
    render();

    const round = (run.history?.length || 0) + 1;
    const started = Date.now();

    try {
      const resp = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nodeId,
          brief: project.brief,
          lockedTopic: project.nodes.topic?.lockedResult || null,
          lockedTitle: project.nodes.title?.lockedResult || null,
          round,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || `生成失败 HTTP ${resp.status}`);
      }
      if (!Array.isArray(data.candidates) || data.candidates.length < 3) {
        throw new Error("接口未返回满 3 个方案");
      }

      const usage = data.metrics || {};
      const metrics = {
        inputTokens: usage.inputTokens || 0,
        outputTokens: usage.outputTokens || 0,
        totalTokens: usage.totalTokens || 0,
        durationMs: usage.durationMs || Date.now() - started,
        modelId: usage.modelId || "api",
        startedAt: nowIso(),
        endedAt: nowIso(),
        nodeId,
        runId: uid("run"),
      };

      run.candidates = data.candidates.slice(0, 3).map((c) => annotateCandidate(c, nodeId));
      run.metrics = metrics;
      run.status = "awaiting_choice";
      run.history.push({ at: nowIso(), candidates: run.candidates, metrics });
      lastGenerateAt = Date.now();

      project.totals.inputTokens += metrics.inputTokens;
      project.totals.outputTokens += metrics.outputTokens;
      project.totals.totalTokens += metrics.totalTokens;
      project.totals.durationMs += metrics.durationMs;
      project.eventLog.push({ type: "generate", nodeId, at: nowIso(), metrics, round, source: "api" });
    } catch (err) {
      console.error(err);
      run.status = "idle";
      run.candidates = [];
      run.lastError = String(err.message || err);
      project.eventLog.push({
        type: "generate_error",
        nodeId,
        at: nowIso(),
        error: run.lastError,
      });
      refreshApiHealth();
    }

    saveProject();
    autoGenInFlight = false;
    render();
  }

  function applyMockCandidates(nodeId) {
    const run = project.nodes[nodeId];
    if (!project.brief) return;
    const round = (run.history?.length || 0) + 1;
    const candidates = mockCandidates(nodeId, project.brief, round).map((c) =>
      annotateCandidate(c, nodeId)
    );
    const metrics = {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      durationMs: 0,
      modelId: "local-mock",
      startedAt: nowIso(),
      endedAt: nowIso(),
      nodeId,
      runId: uid("run"),
    };
    run.candidates = candidates;
    lastGenerateAt = Date.now();
    run.metrics = metrics;
    run.selectedCandidateId = null;
    run.lastError = null;
    run.status = "awaiting_choice";
    run.history.push({ at: nowIso(), candidates, metrics, source: "mock" });
    project.eventLog.push({ type: "generate", nodeId, at: nowIso(), metrics, round, source: "mock" });
    saveProject();
    render();
  }

  function maybeAutoGenerate() {
    if (!project || autoGenInFlight) return;
    const nodeId = project.currentNode;
    if (nodeId !== "topic" && nodeId !== "title" && nodeId !== "content") return;
    const run = project.nodes[nodeId];
    if (run.lastError || run.status === "generating") return;
    if (run.status === "awaiting_choice" && run.candidates.length === 3) return;
    if (run.status === "confirmed") return;
    if (!project.brief) return;
    autoGenInFlight = true;
    generateDirections();
  }

  function wait(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function confirmNode() {
    const nodeId = project.currentNode;
    const run = project.nodes[nodeId];
    if (!run.selectedCandidateId) return;

    const chosen = run.candidates.find((c) => c.id === run.selectedCandidateId);
    if (!chosen) return;

    const risk = compliance.scan(chosen.content);
    if (!risk.ok) {
      const ok = confirm(
        `所选文案含风险词：${risk.hits.join("、")}\n建议修改后再发布。仍要确认并进入下一步吗？`
      );
      if (!ok) return;
    }

    run.lockedResult = chosen;
    run.status = "confirmed";
    project.eventLog.push({
      type: "confirm",
      nodeId,
      candidateId: run.selectedCandidateId,
      at: nowIso(),
    });

    const idx = nodeIndex(nodeId);
    const next = NODES[idx + 1];
    if (next) {
      project.currentNode = next.id;
      if (project.nodes[next.id].status === "voided") {
        project.nodes[next.id] = emptyNode(next.id);
      }
    }

    saveProject();
    render();
    maybeAutoGenerate();
  }

  function saveBriefFromForm(form) {
    const data = new FormData(form);
    const platforms = data.getAll("platforms").map(String);
    const brief = {
      productId: project.brief?.productId,
      facts: data.get("facts").trim(),
      scene: data.get("scene").trim(),
      limits: data.get("limits").trim(),
      productName: String(data.get("productName") || "").trim(),
      audience: String(data.get("audience") || "").trim(),
      highlight: String(data.get("highlight") || "").trim(),
      tone: String(data.get("tone") || "").trim(),
      platforms,
    };
    if (!brief.productName) {
      alert("请先填写商品名称");
      return;
    }
    if (!platforms.length) {
      alert("请至少选择一个发布平台（小红书 / 抖音）");
      return;
    }
    project.brief = brief;
    project.title = brief.productName;
    project.nodes.intake.status = "confirmed";
    project.nodes.intake.lockedResult = brief;
    if (data.has("remember")) {
      const items = products();
      const i = items.findIndex(x => x.productName === brief.productName);
      if (i < 0 || confirm("更新商品库里的同名资料？取消则只用于本次创作。")) {
        if (i >= 0) items.splice(i, 1);
        saveProducts([brief, ...items]);
      }
    }
    project.currentNode = "topic";
    project.nodes.topic = emptyNode("topic");
    project.eventLog.push({ type: "confirm", nodeId: "intake", at: nowIso() });
    // 进入选题步时清空，确保自动产出全新 3 方案
    project.nodes.title = emptyNode("title");
    saveProject();
    render();
    maybeAutoGenerate();
  }

  function productKey() {
    return "wenan-products-v1:" + (authUser ? "user:" + authUser.username : "guest");
  }

  function products() {
    return JSON.parse(localStorage.getItem(productKey()) || "[]");
  }

  function saveProducts(items) {
    localStorage.setItem(productKey(), JSON.stringify(items));
  }

  function renderIntake() {
    const b = project.brief || {};
    const platforms = b.platforms || ["小红书", "抖音"];
    const checked = (name) => (platforms.includes(name) ? "checked" : "");

    return `
      <div class="stage-head">
        <div>
          <h1>输入商品</h1>
          <p>填写已核实的商品资料，先选创作角度，再写标题和正文。</p>
        </div>
        <div class="chip-row">
          <span class="chip accent">文案生产</span>
          <span class="chip">标题 + 正文</span>
        </div>
      </div>
      <form id="briefForm" class="form-grid">
        <div class="field full">
          <label for="library">商品库 · 当前浏览器</label>
          <div class="chip-row">
            <select id="library" style="flex:1;min-width:0">
              <option value="">选择已存商品，填入下方表单</option>
              ${products().map((item,i) => `<option value="${i}">${escapeHtml(item.productName)}</option>`).join("")}
            </select>
            <button type="button" class="btn ghost" id="forgetProduct" disabled>移出商品库</button>
          </div>
        </div>
        <div class="field full">
          <label for="productName">商品名称</label>
          <input id="productName" name="productName" required placeholder="例如：便携手冲咖啡套装" value="${escapeAttr(b.productName || "")}" />
        </div>
        <div class="field">
          <label for="scene">使用场景</label>
          <input id="scene" name="scene" placeholder="如早高峰通勤、办公室午休" value="${escapeAttr(b.scene || "")}">
        </div>
        <div class="field">
          <label for="facts">规格与事实依据</label>
          <input id="facts" name="facts" placeholder="如容量、材质、价格、实测记录" value="${escapeAttr(b.facts || "")}">
        </div>
        <div class="field full">
          <label for="limits">表达限制</label>
          <input id="limits" name="limits" placeholder="如不提竞品、不承诺保温时长" value="${escapeAttr(b.limits || "")}">
        </div>
        <div class="field full">
          <label><input style="width:auto" type="checkbox" name="remember"> 提交时保存到本机商品库</label>
        </div>
        <div class="field">
          <label for="audience">面向谁</label>
          <input id="audience" name="audience" placeholder="例如：宝妈 / 打工人 / 学生党" value="${escapeAttr(b.audience || "")}" />
        </div>
        <div class="field">
          <label for="tone">语气</label>
          <select id="tone" name="tone">
            ${option("真实姐妹聊", b.tone)}
            ${option("冷静测评", b.tone)}
            ${option("活泼口播", b.tone)}
          </select>
        </div>
        <div class="field full">
          <label for="highlight">一句话卖点 / 想强调的点</label>
          <input id="highlight" name="highlight" placeholder="例如：出门也能手冲、三分钟出杯、不占包" value="${escapeAttr(b.highlight || "")}" />
        </div>
        <div class="field full">
          <label>发布平台（可多选）</label>
          <div class="chip-row platform-picks">
            <label class="pick"><input type="checkbox" name="platforms" value="小红书" ${checked("小红书")} /> 小红书</label>
            <label class="pick"><input type="checkbox" name="platforms" value="抖音" ${checked("抖音")} /> 抖音</label>
          </div>
        </div>
        <div class="actions full">
          <button type="submit" class="btn primary">确认商品，开始策划选题</button>
        </div>
      </form>
    `;
  }

  function option(value, selected) {
    const sel = value === selected ? "selected" : "";
    return `<option value="${escapeAttr(value)}" ${sel}>${escapeHtml(value)}</option>`;
  }

  function renderGenerateNode(nodeId) {
    const meta = NODES.find((n) => n.id === nodeId);
    const run = project.nodes[nodeId];
    const metricsChip = run.metrics
      ? `<span class="chip">本次 ${run.metrics.totalTokens} tokens · ${formatDuration(run.metrics.durationMs)} · ${escapeHtml(run.metrics.modelId || "")}</span>`
      : `<span class="chip">生成中/待生成</span>`;

    const hint =
      "本步固定产出 <strong>3 种不同方案</strong>。请先点选其中一个，再点确认进入下一步；未选择无法继续。";

    let body = "";
    if (run.status === "generating" || (autoGenInFlight && !run.candidates.length)) {
      body = `<div class="generating"><span class="spinner"></span>正在调用 ${escapeHtml(apiHealth.model || "模型")} 生成 3 种方案…</div>`;
    } else if (run.candidates.length) {
      const selected = run.candidates.find((c) => c.id === run.selectedCandidateId);
      const pickBanner = selected
        ? `<div class="pick-banner is-ready">已选择：${escapeHtml(selected.label)}。确认后进入下一步。</div>`
        : `<div class="pick-banner">请从下面 3 个方案中选择 1 个，然后才能下一步。</div>`;

      body =
        pickBanner +
        `<div class="candidates">${run.candidates
          .map((c, idx) => {
            const axis = AXIS.find((a) => a.id === c.axis)?.label || c.axis;
            const isSelected = c.id === run.selectedCandidateId ? "is-selected" : "";
            const chars = c.chars ?? compliance.countChars(c.content);
            const hits = c.riskHits || compliance.scan(c.content).hits;
            const advice = c.advice || (nodeId === "title" ? compliance.titleAdvice(chars) : "");
            const riskHtml = hits.length
              ? `<span class="meta-chip warn">风险词：${escapeHtml(hits.join("、"))}</span>`
              : `<span class="meta-chip ok">合规初检通过</span>`;
            return `
            <button type="button" class="candidate ${isSelected}" data-id="${c.id}">
              <span class="axis">${escapeHtml(axis)} · ${idx + 1}/3</span>
              <h3>${escapeHtml(c.label)}</h3>
              <p class="body">${escapeHtml(c.content)}</p>
              <p class="why">${escapeHtml(c.rationale)}</p>
              <div class="candidate-meta">
                <span class="meta-chip">${chars} 字</span>
                ${riskHtml}
                ${advice ? `<span class="meta-chip">${escapeHtml(advice)}</span>` : ""}
              </div>
            </button>`;
          })
          .join("")}</div>`;
    } else if (run.lastError) {
      body = `<div class="error-box"><strong>生成失败</strong><br/>${escapeHtml(run.lastError)}<br/>可重试接口，或临时用本地模拟方案继续。</div>`;
    } else {
      body = `<div class="empty-hint">即将调用 API 生成 3 种方案…</div>`;
    }

    const canConfirm = run.status === "awaiting_choice" && !!run.selectedCandidateId;
    const nextLabel = nodeId === "topic" ? "确认选题，进入标题" : nodeId === "title" ? "确认所选标题，进入正文" : "确认所选正文，进入成稿";
    const showMock = !!run.lastError && run.status !== "generating";

    return `
      <div class="stage-head">
        <div>
          <h1>${escapeHtml(meta.name)}</h1>
          <p>${hint}</p>
          <p class="platform-line">平台：${escapeHtml(platformLabel(project.brief))}</p>
        </div>
        <div class="chip-row">
          <span class="chip accent">三选一</span>
          <span class="chip">${escapeHtml(meta.name)}</span>
          ${metricsChip}
        </div>
      </div>
      ${nodeId !== "topic" && project.nodes.topic.lockedResult ? `<p class="pick-banner">已选方向 · ${escapeHtml(project.nodes.topic.lockedResult.content)}</p>` : ""}
      ${body}
      ${canConfirm ? `<div class="field full">
        <label for="draft">编辑已选方案 · 选中任意文字即可替换，失焦自动保存</label>
        <textarea id="draft" rows="${nodeId === "content" ? 9 : 3}">${escapeHtml(run.candidates.find(c => c.id === run.selectedCandidateId).content)}</textarea>
        <div id="draftStats" class="platform-line"></div>
      </div>` : ""}
      <div class="actions">
        <button type="button" class="btn" id="btnGenerate" ${run.status === "generating" ? "disabled" : ""}>
          ${run.candidates.length ? "不满意？重新生成 3 方案" : "重新调用接口生成"}
        </button>
        ${showMock ? `<button type="button" class="btn ghost" id="btnMock">改用本地模拟 3 方案</button>` : ""}
        <button type="button" class="btn primary" id="btnConfirm" ${canConfirm ? "" : "disabled"}>
          ${nextLabel}
        </button>
        <button type="button" class="btn ghost" id="btnRollbackPrev">查看上一节点</button>
      </div>
    `;
  }

  function renderExport() {
    const title = project.nodes.title.lockedResult;
    const content = project.nodes.content.lockedResult;
    const ready = title && content;
    const packText = ready ? buildExportText() : "";

    return `
      <div class="stage-head">
        <div>
          <h1>一键成稿</h1>
          <p>可直接复制到 ${escapeHtml(platformLabel(project.brief))} 发布。关闭页面后可从「最近项目」恢复。</p>
        </div>
        <div class="chip-row">
          <span class="chip accent">可发布</span>
          <span class="chip">${project.totals.totalTokens} tokens</span>
          <span class="chip">${formatDuration(project.totals.durationMs)}</span>
        </div>
      </div>
      ${
        ready
          ? `<div class="export-pack">
              <div class="export-item"><h3>商品</h3><p>${escapeHtml(project.brief.productName)}</p></div>
              <div class="export-item"><h3>平台</h3><p>${escapeHtml(platformLabel(project.brief))}</p></div>
              <div class="export-item"><h3>标题方向</h3><p>${escapeHtml(title.label || "")}</p></div>
              <div class="export-item"><h3>标题</h3><p>${escapeHtml(title.content)}</p></div>
              <div class="export-item"><h3>正文方向</h3><p>${escapeHtml(content.label || "")}</p></div>
              <div class="export-item"><h3>正文</h3><p>${escapeHtml(content.content)}</p></div>
            </div>
            <div class="preview-block">
              <h3>发布预览</h3>
              <pre>${escapeHtml(packText)}</pre>
            </div>
            <div class="actions export-actions-row">
              <button type="button" class="btn primary" id="btnCopyPack">复制全部</button>
              <button type="button" class="btn" id="btnCopyXhs">复制小红书版</button>
              <button type="button" class="btn" id="btnCopyDy">复制抖音版</button>
              <button type="button" class="btn" id="btnCopyTitle">只复制标题</button>
              <button type="button" class="btn" id="btnCopyBody">只复制正文</button>
              <button type="button" class="btn" id="btnDownload">下载 .txt</button>
              <button type="button" class="btn ghost" id="btnRollbackPrev">查看上一节点</button>
            </div>`
          : `<div class="empty-hint">标题或正文尚未确认，请继续上一步。</div>`
      }
    `;
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function escapeAttr(str) {
    return escapeHtml(str).replaceAll("'", "&#39;");
  }

  function renderStage() {
    if (!project) {
      els.stage.innerHTML = `<div class="empty-hint">正在准备项目…</div>`;
      return;
    }
    const nodeId = project.currentNode;
    if (nodeId === "intake") els.stage.innerHTML = renderIntake();
    else if (nodeId === "export") els.stage.innerHTML = renderExport();
    else els.stage.innerHTML = renderGenerateNode(nodeId);
    bindStageEvents();
  }

  function bindStageEvents() {
    const briefForm = document.getElementById("briefForm");
    if (briefForm) {
      const library = document.getElementById("library");
      const remove = document.getElementById("forgetProduct");
      library.onchange = () => {
        remove.disabled = library.value === "";
        const item = products()[library.value];
        if (!item) return;
        for (const key of ["productName","scene","facts","limits","highlight","audience","tone"])
          briefForm.elements.namedItem(key).value = item[key] || "";
        briefForm.querySelectorAll('[name="platforms"]').forEach(el => {
          el.checked = item.platforms.includes(el.value);
        });
      };
      remove.onclick = () => {
        if (library.value === "" || !confirm("从商品库移除？已有项目不受影响。")) return;
        saveProducts(products().filter((_,i) => i !== Number(library.value)));
        library.selectedOptions[0].remove();
        library.value = "";
        Array.from(library.options).slice(1).forEach((o,i) => o.value = i);
        remove.disabled = true;
      };
      briefForm.addEventListener("submit", (e) => {
        e.preventDefault();
        saveBriefFromForm(briefForm);
      });
    }

    const draft = document.getElementById("draft");
    if (draft) {
      const node = project.currentNode;
      const run = project.nodes[node];
      const index = run.candidates.findIndex(c => c.id === run.selectedCandidateId);
      const card = els.stage.querySelectorAll(".candidate")[index];
      draft.oninput = () => {
        const value = draft.value.trim();
        document.getElementById("btnConfirm").disabled = !value;
        const hits = compliance.scan(value).hits;
        document.getElementById("draftStats").textContent = compliance.countChars(value) + " 字 · " +
          (hits.length ? "风险词：" + hits.join("、") : "未发现已知风险词");
      };
      draft.onchange = () => {
        const content = draft.value.trim();
        if (!content) return;
        const c = annotateCandidate({...run.candidates[index], content}, node);
        run.candidates = run.candidates.slice();
        run.candidates[index] = c;
        card.querySelector(".body").textContent = content;
        card.querySelector(".candidate-meta").textContent = document.getElementById("draftStats").textContent;
        saveProject();
      };
      draft.oninput();
    }
    document.getElementById("btnGenerate")?.addEventListener("click", () => generateDirections());
    document.getElementById("btnMock")?.addEventListener("click", () => {
      applyMockCandidates(project.currentNode);
    });
    document.getElementById("btnConfirm")?.addEventListener("click", () => confirmNode());
    document.getElementById("btnRollbackPrev")?.addEventListener("click", () => {
      const idx = nodeIndex(project.currentNode);
      if (idx <= 0) return;
      reviewNode(NODES[idx - 1].id);
    });

    async function copyText(text, okMsg) {
      try {
        await navigator.clipboard.writeText(text);
        alert(okMsg || "已复制到剪贴板");
      } catch {
        prompt("复制以下内容：", text);
      }
    }

    document.getElementById("btnCopyPack")?.addEventListener("click", () => {
      copyText(buildExportText(), "已复制全部成稿");
    });
    document.getElementById("btnCopyXhs")?.addEventListener("click", () => {
      copyText(buildPlatformPack("xhs"), "已复制小红书版");
    });
    document.getElementById("btnCopyDy")?.addEventListener("click", () => {
      copyText(buildPlatformPack("dy"), "已复制抖音版");
    });
    document.getElementById("btnCopyTitle")?.addEventListener("click", () => {
      copyText(project.nodes.title.lockedResult?.content || "", "已复制标题");
    });
    document.getElementById("btnCopyBody")?.addEventListener("click", () => {
      copyText(project.nodes.content.lockedResult?.content || "", "已复制正文");
    });
    document.getElementById("btnDownload")?.addEventListener("click", () => {
      const text = buildExportText();
      const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(project.title || "文案成稿").replace(/[\\/:*?"<>|]/g, "_")}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    });

    els.stage.querySelectorAll(".candidate").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-id");
        const run = project.nodes[project.currentNode];
        run.selectedCandidateId = id;
        project.eventLog.push({
          type: "select",
          nodeId: project.currentNode,
          candidateId: id,
          at: nowIso(),
        });
        saveProject();
        render();
      });
    });
  }

  function splitBodyForPlatforms(body) {
    const text = String(body || "");
    const marker = /抖音口播版[:：]?/;
    if (marker.test(text)) {
      const parts = text.split(marker);
      return {
        xhs: parts[0].trim(),
        dy: (parts[1] || "").trim() || text.trim(),
      };
    }
    return { xhs: text.trim(), dy: text.trim() };
  }

  function buildExportText() {
    const title = project.nodes.title.lockedResult;
    const content = project.nodes.content.lockedResult;
    const t = title?.content || "";
    const c = content?.content || "";
    const risk = compliance.scan(`${t}\n${c}`);
    return [
      `【文案生产】${project.title || ""}`,
      `平台：${platformLabel(project.brief)}`,
      `标题方向：${title?.label || "-"}`,
      `正文方向：${content?.label || "-"}`,
      `合计 Token：${project.totals.totalTokens}`,
      `合计耗时：${formatDuration(project.totals.durationMs)}`,
      `合规初检：${risk.ok ? "通过" : "含风险词 " + risk.hits.join("、")}`,
      "",
      "—— 标题 ——",
      t,
      "",
      "—— 正文 ——",
      c,
    ].join("\n");
  }

  function buildPlatformPack(platform) {
    const title = project.nodes.title.lockedResult?.content || "";
    const body = project.nodes.content.lockedResult?.content || "";
    const parts = splitBodyForPlatforms(body);
    if (platform === "xhs") {
      return [`【小红书发布】`, title, "", parts.xhs].join("\n");
    }
    return [`【抖音发布】`, title, "", "【口播】", parts.dy].join("\n");
  }

  function eventLabel(ev) {
    const map = {
      create: "创建项目",
      generate: `生成 ${ev.nodeId || ""}`.trim(),
      generate_error: `生成失败 ${ev.nodeId || ""}`.trim(),
      select: `选择方案 ${ev.nodeId || ""}`.trim(),
      confirm: `确认 ${ev.nodeId || ""}`.trim(),
      rollback: `回滚到 ${ev.toNode || ""}`.trim(),
    };
    return map[ev.type] || ev.type;
  }

  function openTimeline() {
    if (!project || !els.timelineList) return;
    const logs = [...(project.eventLog || [])].reverse();
    els.timelineList.innerHTML = logs.length
      ? logs
          .map((ev) => {
            const extra =
              ev.metrics
                ? ` · ${ev.metrics.totalTokens || 0} tokens / ${formatDuration(ev.metrics.durationMs || 0)}`
                : ev.error
                  ? ` · ${ev.error}`
                  : "";
            return `<li><time>${escapeHtml(formatProjectDate(ev.at))}</time>${escapeHtml(eventLabel(ev))}${escapeHtml(extra)}</li>`;
          })
          .join("")
      : `<li>暂无记录</li>`;
    els.timelineModal.showModal();
  }

  function exportProjectJson() {
    if (!project) return;
    const blob = new Blob([JSON.stringify(project, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(project.title || "project").replace(/[\\/:*?"<>|]/g, "_")}-${project.projectId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importProjectJson(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result || ""));
        if (!data || !data.projectId || !data.nodes) {
          throw new Error("JSON 不是有效的文案生产项目");
        }
        project = data;
        saveProject();
        render();
        alert("项目已导入");
      } catch (err) {
        alert(`导入失败：${err.message || err}`);
      }
    };
    reader.readAsText(file, "utf-8");
  }

  function render() {
    if (project && !project.nodes.topic) {
      const topic = project.nodes.topic = emptyNode("topic");
      if (project.currentNode !== "intake") topic.status = "confirmed";
    }
    updateTopbar();
    renderSteps();
    renderStage();
    maybeAutoGenerate();
  }

  function formatProjectDate(iso) {
    if (!iso) return "未知日期";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "未知日期";
    return d.toLocaleString("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  async function deleteProject(projectId) {
    const index = loadIndex();
    const local = index[projectId];
    const cloudMeta = cloudProjectIndex.find((p) => p.projectId === projectId);
    const name = (local && local.title) || (cloudMeta && cloudMeta.title) || "未命名";
    if (!confirm(`确定删除项目「${name}」？删除后不可恢复。`)) return;

    if (authUser) {
      try {
        await cloudDeleteProject(projectId);
      } catch (err) {
        alert(`云端删除失败：${err.message || err}`);
        return;
      }
    }

    if (index[projectId]) {
      delete index[projectId];
      localStorage.setItem(STORAGE_KEY, JSON.stringify(index));
    }

    const lastId = localStorage.getItem(LAST_ID_KEY);
    if (lastId === projectId) localStorage.removeItem(LAST_ID_KEY);

    if (project && project.projectId === projectId) {
      const remaining = Object.values(index).sort((a, b) =>
        a.updatedAt < b.updatedAt ? 1 : -1
      );
      if (remaining.length) {
        project = remaining[0];
        localStorage.setItem(LAST_ID_KEY, project.projectId);
      } else {
        project = createProject();
        saveProject();
      }
      render();
    }

    openProjectsModal();
  }

  async function openProjectsModal() {
    els.projectList.innerHTML = `<li class="project-empty">加载中…</li>`;
    els.projectModal.showModal();
    const items = await listProjectsForUi();
    const cloudHint = authUser
      ? `<li class="project-empty">已登录云端账号 · ${escapeHtml(authUser.username)}</li>`
      : `<li class="project-empty">未登录：仅显示本机项目。点「未登录」注册后可云端同步。</li>`;

    els.projectList.innerHTML =
      cloudHint +
      (items.length === 0
        ? `<li class="project-empty">暂无保存的项目</li>`
        : items
            .map((p) => {
              const producedAt = formatProjectDate(p.createdAt || p.updatedAt);
              const updatedAt = formatProjectDate(p.updatedAt);
              const current = project && project.projectId === p.projectId;
              const source = p._localOnly ? "本机" : "云端";
              return `
          <li class="project-row${current ? " is-current" : ""}">
            <button type="button" class="project-open" data-id="${p.projectId}">
              <strong>${escapeHtml(p.title || "未命名")}${current ? " · 当前" : ""} <span class="cloud-badge">${source}</span></strong>
              <span class="project-date">生产日期：${escapeHtml(producedAt)}</span>
              <span class="project-meta">最近更新：${escapeHtml(updatedAt)}</span>
            </button>
            <button type="button" class="btn danger project-delete" data-delete="${p.projectId}" title="删除项目">删除</button>
          </li>`;
            })
            .join(""));

    els.projectList.querySelectorAll(".project-open[data-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-id");
        try {
          if (authUser) {
            const remote = await cloudLoadProject(id);
            project = remote;
            const index = loadIndex();
            index[id] = remote;
            localStorage.setItem(STORAGE_KEY, JSON.stringify(index));
          } else {
            const index = loadIndex();
            if (!index[id]) return;
            project = index[id];
          }
          localStorage.setItem(LAST_ID_KEY, id);
          els.projectModal.close();
          render();
        } catch (err) {
          alert(`打开失败：${err.message || err}`);
        }
      });
    });

    els.projectList.querySelectorAll(".project-delete[data-delete]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        deleteProject(btn.getAttribute("data-delete"));
      });
    });
  }

  function newProject() {
    project = createProject();
    saveProject();
    render();
  }

  function syncAuthModalUi() {
    if (!els.authTitle) return;
    if (authUser) {
      els.authTitle.textContent = `已登录 · ${authUser.username}`;
      els.authSubmit.hidden = true;
      els.authSwitch.hidden = true;
      els.authLogout.hidden = false;
      els.authForm.querySelectorAll("input").forEach((el) => {
        el.disabled = true;
      });
    } else {
      els.authTitle.textContent = authModeRegister ? "注册账号" : "登录账号";
      els.authSubmit.hidden = false;
      els.authSubmit.textContent = authModeRegister ? "注册并登录" : "登录";
      els.authSwitch.hidden = false;
      els.authSwitch.textContent = authModeRegister ? "已有账号？去登录" : "没有账号？去注册";
      els.authLogout.hidden = true;
      els.authForm.querySelectorAll("input").forEach((el) => {
        el.disabled = false;
      });
    }
    if (els.authError) {
      els.authError.hidden = true;
      els.authError.textContent = "";
    }
  }

  function openAuthModal() {
    syncAuthModalUi();
    els.authModal?.showModal();
  }

  async function restoreAuthSession() {
    const token = getAuthToken();
    const cached = localStorage.getItem(AUTH_USER_KEY);
    if (cached) {
      try {
        authUser = JSON.parse(cached);
      } catch {
        authUser = null;
      }
    }
    updateAuthButton();
    if (!token) {
      authUser = null;
      updateAuthButton();
      return;
    }
    try {
      const data = await apiFetch("/api/auth/me");
      setAuthSession(token, data.user);
    } catch {
      setAuthSession("", null);
    }
  }

  els.btnProjects.addEventListener("click", () => openProjectsModal());
  els.btnAuth?.addEventListener("click", openAuthModal);
  els.authClose?.addEventListener("click", () => els.authModal?.close());
  els.authSwitch?.addEventListener("click", () => {
    authModeRegister = !authModeRegister;
    syncAuthModalUi();
  });
  els.authLogout?.addEventListener("click", async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST", body: "{}" });
    } catch {
      /* ignore */
    }
    setAuthSession("", null);
    cloudProjectIndex = [];
    syncAuthModalUi();
    els.authModal?.close();
  });
  els.authForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(els.authForm);
    const username = String(fd.get("username") || "").trim();
    const password = String(fd.get("password") || "");
    els.authError.hidden = true;
    els.authSubmit.disabled = true;
    try {
      const path = authModeRegister ? "/api/auth/register" : "/api/auth/login";
      const data = await apiFetch(path, {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      setAuthSession(data.token, data.user);
      await migrateLocalToCloud();
      if (project) await cloudSaveProject(project);
      syncAuthModalUi();
      alert(authModeRegister ? "注册成功，本机项目已尝试同步到云端。" : "登录成功，本机项目已尝试同步到云端。");
      els.authModal.close();
    } catch (err) {
      els.authError.hidden = false;
      els.authError.textContent = err.message || String(err);
    } finally {
      els.authSubmit.disabled = false;
    }
  });
  els.btnTimeline?.addEventListener("click", openTimeline);
  els.btnExportProject?.addEventListener("click", exportProjectJson);
  els.importFile?.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) importProjectJson(file);
    e.target.value = "";
  });
  els.btnReset.addEventListener("click", () => {
    if (confirm("创建新项目？当前进度已自动保存在「最近项目」。")) newProject();
  });

  els.confirmModal.addEventListener("close", () => {
    if (els.confirmModal.returnValue === "ok" && pendingRollbackTo) {
      rollbackTo(pendingRollbackTo);
    }
    pendingRollbackTo = null;
  });

  window.writerBridge = {
    list: listProjectsForUi,
    async open(meta) {
      const next = authUser && !meta._localOnly
        ? await cloudLoadProject(meta.projectId) : loadIndex()[meta.projectId];
      if (!next) throw Error("未找到项目");
      project = next;
      localStorage.setItem(LAST_ID_KEY, project.projectId);
      render();
    },
    start(item) {
      project = createProject({productName:item.name});
      project.brief = {
        productId:item.id, productName:item.name, audience:item.audience,
        highlight:item.highlight, scene:item.scene, limits:item.limits,
        facts:[item.category,item.brand,item.sku,item.price && ("价格：" + item.price),item.description,
          ...Object.entries(item.attrs || {}).filter(([,v])=>v).map(([k,v])=>k+"："+v)].filter(Boolean).join(" · "),
        tone:"真实姐妹聊", platforms:["小红书","抖音"]
      };
      saveProject();
      render();
    }
  };
  const lastId = localStorage.getItem(LAST_ID_KEY);
  const index = loadIndex();
  if (lastId && index[lastId]) {
    project = index[lastId];
  } else {
    project = createProject({ productName: "便携手冲咖啡套装" });
    project.brief = {
      productName: "便携手冲咖啡套装",
      audience: "打工人 / 出差党",
      highlight: "出门也能手冲，三分钟出杯",
      tone: "真实姐妹聊",
      platforms: ["小红书", "抖音"],
    };
    saveProject();
  }

  restoreAuthSession().finally(() => {
    refreshApiHealth();
    setInterval(refreshApiHealth, 30000);
    render();
  });
})();
