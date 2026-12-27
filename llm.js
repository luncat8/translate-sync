// owns: LLM server list, prompt builder, API client, and request/response log
// edit for: default server ports, prompt template, log formatting
(function (root) {
	const TS = (root.TS ||= {});

	const SERVERS = [
		{ id: 'unsloth', label: 'Unsloth Desktop', baseUrl: 'http://127.0.0.1:8888/v1' },
		{ id: 'llamacpp', label: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080/v1' },
		{ id: 'atomic', label: 'Atomic Chat', baseUrl: 'http://127.0.0.1:1337/v1' },
		{ id: 'kobold', label: 'KoboldCpp', baseUrl: 'http://127.0.0.1:5001/v1' },
		{ id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
		{ id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
		{ id: 'vllm', label: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1' },
		{ id: 'oobabooga', label: 'Text Generation WebUI', baseUrl: 'http://127.0.0.1:5000/v1' },
		{ id: 'gpt4all', label: 'GPT4All', baseUrl: 'http://127.0.0.1:4891/v1' },
	];

	function buildPrompt(opts) {
		const fixSource = Boolean(opts?.fixSource);
		const translate = opts?.translate !== false;
		const rules = [
			'- First decide for left data whether it needs any change at all.',
			fixSource
				? '- Left data: make a minimal fix only if one is needed (typos, punctuation marks), keeping meaning unchanged. If no fix is needed, omit the "## left data:" section entirely — never repeat unchanged left data.'
				: '- Left data never changes here: omit the "## left data:" section entirely — never repeat unchanged left data.',
			translate
				? '- Translate or update right data from left data, keeping style, rhythm and emphasis.'
				: '- Keep right data unchanged unless needed for alignment.',
			'- Return only the sections below that apply, with no extra commentary or markdown fences.',
		];
		return [
			'Task:',
			...rules,
			'',
			'Output format:',
			'## left data:',
			'<left text — only when left data changed; omit this whole section when it did not>',
			'## right data:',
			'<right text>',
		].join('\n');
	}

	function buildUserMessage(prompt, left, right) {
		const body = `## left data:\n${left}\n## right data:\n${right}`;
		const head = String(prompt || '').trim();
		return head ? `${head}\n\n---\n${body}` : body;
	}

	function extractAssistantText(payload) {
		if (!payload || typeof payload !== 'object') return '';
		const choice = payload.choices?.[0];
		const content = choice?.message?.content;
		if (typeof content === 'string') return content;
		if (Array.isArray(content)) return content.map((part) => typeof part === 'string' ? part : part?.text || '').join('');
		if (typeof choice?.text === 'string') return choice.text;
		return '';
	}

	function stripCodeFence(text) {
		const trimmed = String(text || '').replace(/\r\n?/g, '\n').trim();
		const m = /^```[a-zA-Z]*\n([\s\S]*?)\n```$/.exec(trimmed);
		return m ? m[1] : trimmed;
	}

	function normalizeBaseUrl(value) {
		return String(value || '').trim().replace(/\/+$/, '');
	}

	function pickInitialServer(discovered, savedUrl) {
		const loaded = discovered.find((s) => s.available && Array.isArray(s.models) && s.models.length > 0);
		if (loaded) return loaded;
		if (savedUrl) {
			const prev = discovered.find((s) => s.baseUrl === savedUrl && s.available);
			if (prev) return prev;
		}
		return discovered.find((s) => s.available) || null;
	}

	async function probe(baseUrl) {
		const res = await fetch('api/llm/probe', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ baseUrl: normalizeBaseUrl(baseUrl) }),
		});
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(data.error || `probe failed (${res.status})`);
		return data;
	}

	const logs = [];

	function formatLogEntry(entry) {
		const lines = [`[${entry.time}] ${entry.kind}`];
		if (entry.url) lines.push(`URL: ${entry.url}`);
		if (entry.model) lines.push(`Model: ${entry.model}`);
		if (entry.request !== undefined) lines.push('--- SEND ---', typeof entry.request === 'string' ? entry.request : JSON.stringify(entry.request, null, 2));
		if (entry.response !== undefined) lines.push('--- RECEIVE ---', typeof entry.response === 'string' ? entry.response : JSON.stringify(entry.response, null, 2));
		if (entry.error) lines.push(`ERROR: ${entry.error}`);
		return lines.join('\n');
	}

	async function discover() {
		const res = await fetch('api/llm/discover');
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(data.error || `discover failed (${res.status})`);
		return Array.isArray(data.servers) ? data.servers : [];
	}

	// Callers may pass plain strings; the walk passes explicit roles to keep its prefix cached.
	function toMessages(list) {
		return list.map((entry) => typeof entry === 'string' ? { role: 'user', content: entry } : entry);
	}

	async function chat({ baseUrl, model, prompt, left, right, messages, maxTokens, stop, reasoningEffort, chatTemplateKwargs, temperature, timeoutMs }) {
		const prepared = toMessages(Array.isArray(messages) ? messages : [buildUserMessage(prompt, left, right)]);
		const requestBody = {
			baseUrl,
			model: model || undefined,
			messages: prepared,
			temperature: typeof temperature === 'number' ? temperature : 0.2,
		};
		if (typeof maxTokens === 'number') requestBody.max_tokens = maxTokens;
		if (Array.isArray(stop)) requestBody.stop = stop;
		if (reasoningEffort) requestBody.reasoning_effort = reasoningEffort;
		if (chatTemplateKwargs && typeof chatTemplateKwargs === 'object') requestBody.chat_template_kwargs = chatTemplateKwargs;
		const controller = typeof AbortController === 'function' && typeof timeoutMs === 'number' ? new AbortController() : null;
		const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
		let res;
		try {
			res = await fetch('api/llm/chat', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(requestBody),
				signal: controller?.signal,
			});
		} catch (error) {
			if (error.name === 'AbortError') Object.assign(error, { message: `LLM request timed out after ${Math.round(timeoutMs / 1000)}s`, status: 408 });
			error.request = requestBody;
			throw error;
		} finally {
			if (timer) clearTimeout(timer);
		}
		const data = await res.json().catch(() => ({}));
		if (!res.ok) {
			const err = new Error(data.error || `LLM request failed (${res.status})`);
			err.status = res.status;
			err.request = requestBody;
			err.response = data;
			throw err;
		}
		return { request: requestBody, response: data, text: extractAssistantText(data) };
	}

	const KNOBS = {
		openai: { reasoningEffort: 'minimal' },
		llamacpp: { chatTemplateKwargs: { enable_thinking: false } },
		none: {},
	};

	async function probeReasoning(baseUrl, model) {
		for (const label of ['openai', 'llamacpp', 'none']) {
			try {
				await chat({ baseUrl, model, messages: [{ role: 'user', content: 'hi' }], maxTokens: 4, ...KNOBS[label] });
				return label;
			} catch (error) {
				if (error.status !== 400) return 'none';
			}
		}
		return 'none';
	}

	async function thinkingKnobs(baseUrl, model) {
		const settings = TS.state?.settings;
		if (!settings) return KNOBS.none;
		const cache = settings.reasoningProbe || (settings.reasoningProbe = {});
		const key = `${baseUrl}\0${model}`;
		if (!cache[key]) {
			cache[key] = await probeReasoning(baseUrl, model);
			TS.store?.saveSoon?.();
		}
		return KNOBS[cache[key]] || KNOBS.none;
	}

	function effortKnobs(mode) {
		if (mode === 'off') return KNOBS.llamacpp;
		if (mode === 'low') return KNOBS.openai;
		if (mode === 'high') return { reasoningEffort: 'high' };
		return KNOBS.none;
	}

	TS.llm = {
		SERVERS,
		logs,
		buildPrompt,
		buildUserMessage,
		extractAssistantText,
		stripCodeFence,
		pickInitialServer,
		normalizeBaseUrl,
		formatLogEntry,
		discover,
		probe,
		chat,
		thinkingKnobs,
		effortKnobs,
		addLog(entry) {
			const item = { time: new Date().toISOString().slice(11, 19), ...entry };
			logs.unshift(item);
			if (logs.length > 50) logs.pop();
			return item;
		},
		clearLogs() {
			logs.length = 0;
		},
	};

	if (typeof module !== 'undefined' && module.exports) module.exports = TS.llm;
})(typeof window !== 'undefined' ? window : globalThis);
