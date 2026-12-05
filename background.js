// Public job page used to resolve a listing's company
const GUEST_JOB = 'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/';
const GUEST_TITLE = '.topcard__title';
const GUEST_COMPANY = 'a.topcard__org-name-link';

// Distribute lookup requests
const SPACING = 3000;
const JITTER = 2000;
const BACKOFF = 60 * 1000; // Doubled after each consecutive failure
const MAX_FAILURES = 3; // Then lookups stop until the browser restarts
const JOB_CACHE_LIMIT = 5000;

const JOB_ID = /^\d+$/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const openSettings = () => browser.runtime.openOptionsPage();

// Store rate limit state in session data
const DEFAULT_STATE = { lastLookup: 0, failures: 0, pausedUntil: 0 };
let state;
const getState = async () => state ??= { ...DEFAULT_STATE, ...(await browser.storage.session.get('limits')).limits };
const saveState = () => browser.storage.session.set({ limits: state });

// Job ID -> company slug, or '' for jobs without a company page.
// Trimmed from the front: Object.keys lists keys below 2^32 - 1 in ascending order, then larger ones
// (current job IDs) in insertion order, so the oldest jobs come first either way.
let jobs;
let saveTimer;
const getJobs = async () => jobs ??= (await browser.storage.local.get({ jobs: {} })).jobs;

const cacheJob = async (jobId, slug) => {
	await getJobs();
	if (jobs[jobId] === slug) {
		return;
	}
	jobs[jobId] = slug;
	clearTimeout(saveTimer);
	saveTimer = setTimeout(() => {
		const ids = Object.keys(jobs);
		for (const id of ids.slice(0, Math.max(0, ids.length - JOB_CACHE_LIMIT))) {
			delete jobs[id];
		}
		browser.storage.local.set({ jobs });
	}, 2000);
}

// Resolves to a slug, or '' when the job is gone or has no company page
const fetchCompany = async (jobId) => {
	const res = await fetch(GUEST_JOB + jobId, { credentials: 'omit' });
	if (res.status === 404 || res.status === 410) {
		return '';
	}
	if (!res.ok) {
		throw new Error(`HTTP ${res.status}`);
	}
	const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
	// A page without a job title is a sign-in wall or redesign, so treat it as a failure rather than caching
	if (!doc.querySelector(GUEST_TITLE)) {
		throw new Error('Unexpected guest page');
	}
	const link = doc.querySelector(GUEST_COMPANY);
	return (link && getSlug(link.getAttribute('href'), GUEST_JOB)) ?? '';
}

// Resolves to a slug ('' for no company page), or null when paused or failed
const lookupNow = async (jobId) => {
	if (Date.now() < state.pausedUntil) {
		return null;
	}

	const wait = state.lastLookup + SPACING + Math.random() * JITTER - Date.now();
	if (wait > 0) {
		await sleep(wait);
	}
	state.lastLookup = Date.now();

	let slug;
	try {
		slug = await fetchCompany(jobId);
	} catch (error) {
		state.failures++;
		if (state.failures >= MAX_FAILURES) {
			state.pausedUntil = Number.MAX_SAFE_INTEGER;
			console.warn('LinkedOut: company lookups stopped for this session', error);
		}
		else {
			state.pausedUntil = Date.now() + BACKOFF * 2 ** (state.failures - 1);
		}
		return null;
	}
	state.failures = 0;
	await cacheJob(jobId, slug);
	return slug;
}

const queue = [];
const pending = new Map(); // Job ID -> result promise, so tabs share requests
let draining = false;

const drain = async () => {
	if (draining) {
		return;
	}
	draining = true;
	try {
		await getState();
		while (queue.length) {
			const { jobId, resolve } = queue.shift();
			// Every job gets an answer, so no tab waits on a request that will never settle
			resolve(await lookupNow(jobId).catch((error) => {
				console.warn('LinkedOut:', error);
				return null;
			}));
			// Saving is also API activity, which keeps the event page from idling out mid-queue
			await saveState();
		}
	} catch (error) {
		console.warn('LinkedOut:', error); // Remaining jobs drain on the next lookup
	} finally {
		draining = false;
	}
}

const lookup = async (jobId) => {
	const slug = (await getJobs())[jobId];
	if (slug !== undefined) {
		return slug;
	}
	if (!pending.has(jobId)) {
		const result = new Promise((resolve) => queue.push({ jobId, resolve }));
		pending.set(jobId, result);
		result.finally(() => pending.delete(jobId));
		drain();
	}
	return pending.get(jobId);
}

browser.action.onClicked.addListener(openSettings);

browser.runtime.onMessage.addListener((message) => {
	const jobId = String(message?.jobId ?? '');
	switch (message?.type) {
		case 'open-settings': // Content scripts can't open the settings page themselves
			openSettings();
			break;
		case 'cache':
			if (JOB_ID.test(jobId) && SLUG.test(message.slug ?? '')) {
				cacheJob(jobId, message.slug);
			}
			break;
		case 'lookup':
			if (JOB_ID.test(jobId)) {
				return lookup(jobId);
			}
			break;
	}
});
