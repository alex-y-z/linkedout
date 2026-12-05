// Job search UI (server-driven React with generated class names)
const CARD = '[role="button"][componentkey^="job-card-component-ref-"]';
const CARD_TITLE = '[data-display-contents="true"] > p';
const RESULTS = '[componentkey="SearchResultsMainContent"]';
const TOP_CARD = '[aria-label^="Company, "][componentkey]';
const TOP_CARD_MENU = ':scope > button[aria-label="More options"]';
const ABOUT = '[componentkey^="JobDetails_AboutTheCompany_"]';
const COMPANY_LINK = 'a[href*="/company/"]';

// Company pages render the legacy app in a same-origin iframe
const PAGE_TITLE = 'h1.org-top-card-summary__title';
const PAGE_ACTIONS = '.org-top-card-primary-actions__inner';
const PAGE_FOLLOW = '.org-company-follow-button';
const PAGE_LINK = '.org-top-card :is(a[href*="/company/"], a[href*="/school/"])';

const LOOKUP_RETRY = 5 * 60 * 1000;
const BUTTON_SPACING = 8;
const SETTLE_TIMEOUT = 1000;

let companies = {}; // Slug (or name key) -> { slug, name, added }
let names = new Map(); // Normalized name -> companies
let settings = { ...DEFAULT_SETTINGS };
let jobs = {}; // Job ID -> company slug, or '' when it has no company page
const listings = new Map(); // Job ID -> { name, title }

const getJobId = (element) => element.getAttribute('componentkey')?.match(/(\d+)$/)?.[1];

const setAttr = (element, name, value) => {
	if (value === null) {
		element.removeAttribute(name);
	}
	else if (element.getAttribute(name) !== value) {
		element.setAttribute(name, value);
	}
}

const setCompanies = (value) => {
	companies = value;
	names = new Map();
	for (const company of Object.values(companies)) {
		const key = normalize(company.name);
		names.set(key, [...(names.get(key) ?? []), company]);
	}
}

const isBlocked = (slug, name) => Boolean((slug && companies[slug]) || companies[nameKey(name)]);

const toggleCompany = (slug, name) => {
	const next = { ...companies };
	if (isBlocked(slug, name)) {
		delete next[slug];
		delete next[nameKey(name)];
	}
	else {
		next[slug || nameKey(name)] = { slug, name, added: Date.now() };
	}
	setCompanies(next);
	browser.storage.local.set({ companies: next });
	scheduleScan();
}

// The background script owns the job cache, so tabs don't overwrite each other
const cacheJob = (jobId, slug) => {
	if (jobs[jobId] !== slug) {
		jobs[jobId] = slug;
		browser.runtime.sendMessage({ type: 'cache', jobId, slug }).catch(() => {});
	}
}

// Lookups run through one rate-limited queue in the background script
const requested = new Map(); // Job ID -> time of the last request

const lookup = (jobId) => {
	const last = requested.get(jobId);
	if (document.visibilityState !== 'visible' || (last && Date.now() - last < LOOKUP_RETRY)) {
		return;
	}
	requested.set(jobId, Date.now());
	browser.runtime.sendMessage({ type: 'lookup', jobId }).then((slug) => {
		if (typeof slug === 'string') { // null when lookups are paused or failed
			jobs[jobId] = slug;
			scheduleScan();
		}
	}).catch(() => {}); // Retried after LOOKUP_RETRY if the background script was unloaded
}

// Names narrow down candidates and slugs confirm them. Unconfirmed matches are treated as blocked until resolved.
// Jobs without a company page, or that can't be looked up, can only be matched by name.
const judge = (jobId, name) => {
	const slug = jobs[jobId];
	if (slug && companies[slug]) {
		return 'blocked'; // Caught even if the company's name has changed since it was blocked
	}
	const matches = names.get(normalize(name));
	if (!matches) {
		return null;
	}
	if (matches.some((company) => !company.slug)) {
		return 'blocked';
	}
	if (slug === undefined) {
		lookup(jobId);
		return 'pending';
	}
	return slug ? null : 'blocked';
}

// Cards dismissed on LinkedIn lose their content, so remember what was read
const readListing = (card, jobId) => {
	const title = card.querySelector(CARD_TITLE);
	const name = title?.parentElement.nextElementSibling?.querySelector('p')?.textContent.trim();
	if (name) {
		const text = (title.querySelector('span[aria-hidden="true"]') ?? title).textContent.trim();
		listings.set(jobId, { name, title: text });
	}
	return listings.get(jobId);
}

const openJob = (jobId) => {
	const card = document.querySelector(`${CARD}[componentkey$="-${jobId}"]`);
	if (card) {
		card.click();
		if (settings.display === 'dim') {
			card.scrollIntoView({ block: 'center', behavior: 'smooth' });
		}
	}
}

const createElement = (tag, className, text) => {
	const element = document.createElement(tag);
	element.className = className;
	if (text) {
		element.textContent = text;
	}
	return element;
}

// LinkedIn re-renders around the banner, so it's kept across re-insertions along with its open state
let banner = null;

const createBanner = () => {
	const element = createElement('div', 'linkedout-banner');
	const toggle = createElement('button', 'linkedout-banner__toggle');
	const settingsButton = createElement('button', 'linkedout-banner__settings', 'Settings');
	const list = createElement('ul', 'linkedout-banner__jobs');
	toggle.type = settingsButton.type = 'button';
	toggle.setAttribute('aria-expanded', 'false');
	toggle.append(createElement('span', 'linkedout-banner__summary'), createElement('span', 'linkedout-banner__chevron'));
	element.append(createElement('div', 'linkedout-banner__bar'), list);
	element.firstChild.append(toggle, settingsButton);

	toggle.addEventListener('click', () => {
		toggle.setAttribute('aria-expanded', String(element.toggleAttribute('data-open')));
	});
	settingsButton.addEventListener('click', () => browser.runtime.sendMessage({ type: 'open-settings' }));
	list.addEventListener('click', (event) => {
		const jobId = event.target.closest('[data-job-id]')?.dataset.jobId;
		if (jobId) {
			openJob(jobId);
		}
	});
	return element;
}

// One banner above the results instead of a placeholder per listing
const updateBanner = (results, blocked) => {
	if (!blocked.length) {
		banner?.remove();
		return;
	}
	if (!settled) {
		return;
	}
	banner ??= createBanner();
	if (results.firstElementChild !== banner) {
		results.prepend(banner); // Sorted first by CSS, ahead of the list's own header
	}

	const signature = blocked.map(({ jobId }) => jobId).join();
	if (banner.dataset.signature === signature) {
		return;
	}
	banner.dataset.signature = signature;

	banner.querySelector('.linkedout-banner__summary').textContent = `Blocking ${blocked.length} listing${blocked.length === 1 ? '' : 's'}`;
	banner.querySelector('.linkedout-banner__jobs').replaceChildren(...blocked.map(({ jobId, title, name }) => {
		const item = createElement('li', '');
		const button = createElement('button', 'linkedout-banner__job', title);
		button.type = 'button';
		button.dataset.jobId = jobId;
		button.append(createElement('span', 'linkedout-banner__company', name));
		item.append(button);
		return item;
	}));
}

// Mark the results list's direct child so CSS can reorder it without moving React's nodes
const getItem = (card, results) => {
	let item = card;
	while (item.parentElement && item.parentElement !== results) {
		item = item.parentElement;
	}
	return item;
}

const scanCards = () => {
	const blockedByList = new Map();
	for (const card of document.querySelectorAll(CARD)) {
		const jobId = getJobId(card);
		const listing = jobId && readListing(card, jobId);
		const verdict = listing ? judge(jobId, listing.name) : null;
		const results = card.closest(RESULTS);
		const item = results ? getItem(card, results) : card;
		setAttr(item, 'data-linkedout', verdict);

		if (results) {
			const separator = item.previousElementSibling;
			if (separator?.tagName === 'HR') {
				setAttr(separator, 'data-linkedout-separator', verdict ? '' : null);
			}
			if (!blockedByList.has(results)) {
				blockedByList.set(results, []);
			}
			if (verdict) {
				blockedByList.get(results).push({ jobId, ...listing });
			}
		}
	}

	for (const [results, blocked] of blockedByList) {
		setAttr(results, 'data-linkedout-results', blocked.length ? '' : null);
		markTrailing(results);
		updateBanner(results, settings.banner ? blocked : []);
	}
}

// Feedback, upsells, page select, and the footer follow the last card. Keep them below blocked listings.
const markTrailing = (results) => {
	const items = [...results.children];
	const last = items.findLastIndex((item) => item.matches(CARD) || item.querySelector(CARD));
	items.forEach((item, index) => setAttr(item, 'data-linkedout-after', last >= 0 && index > last ? '' : null));
}

const createButton = (classes) => {
	const button = createElement('button', ['linkedout-button', ...classes].join(' '));
	button.type = 'button';
	button.addEventListener('click', (event) => {
		event.preventDefault();
		event.stopPropagation();
		toggleCompany(button.dataset.slug || null, button.dataset.name);
	});
	return button;
}

// Match the spacing between LinkedIn's own buttons
const setSpacing = (button, property) => {
	let row = button.parentElement;
	while (row && getComputedStyle(row).display === 'contents') {
		row = row.parentElement;
	}
	const gap = (row && parseFloat(getComputedStyle(row).columnGap)) || 0;
	button.style[property] = `${BUTTON_SPACING - gap}px`;
}

// LinkedIn reuses the details pane between jobs, so buttons are refreshed on every scan
const placeButton = (scope, insert, slug, name, classes = []) => {
	if (!name) {
		return;
	}
	let button = scope.querySelector('.linkedout-button');
	if (!button) {
		if (!settled) {
			return;
		}
		button = createButton(classes);
		insert(button);
	}

	const blocked = isBlocked(slug, name);
	const label = blocked ? 'Unblock' : 'Block';
	button.dataset.slug = slug ?? '';
	button.dataset.name = name;
	setAttr(button, 'aria-pressed', String(blocked));
	setAttr(button, 'title', blocked ? `Show listings from ${name} again` : `Hide listings from ${name}`);
	if (button.textContent !== label) {
		button.textContent = label;
	}
}

// Details pane header, next to the company name
const scanTopCard = () => {
	for (const label of document.querySelectorAll(TOP_CARD)) {
		const link = label.closest(COMPANY_LINK) ?? label.querySelector(COMPANY_LINK);
		const slug = link && getSlug(link.getAttribute('href'), location.href);
		const name = label.textContent.trim() || label.getAttribute('aria-label').replace(/^Company, /, '').replace(/\.$/, '');
		const jobId = getJobId(label);
		if (jobId && slug) {
			cacheJob(jobId, slug);
		}

		const row = label.closest('[data-display-contents="true"]') ?? link ?? label;
		const menu = row.parentElement?.querySelector(TOP_CARD_MENU);
		const insert = (button) => {
			menu ? menu.before(button) : row.after(button);
			setSpacing(button, 'marginRight');
		};
		placeButton(row.parentElement, insert, slug, name, ['linkedout-button--top']);
	}
}

// "About the company" section, next to follow button
const scanAboutCompany = () => {
	for (const section of document.querySelectorAll(ABOUT)) {
		const link = section.querySelector(COMPANY_LINK);
		const follow = link?.nextElementSibling;
		if (!link || !follow) {
			continue;
		}
		const slug = getSlug(link.getAttribute('href'), location.href);
		const name = link.querySelector('p')?.textContent.trim();
		const jobId = getJobId(section);
		if (jobId && slug) {
			cacheJob(jobId, slug);
		}
		const insert = (button) => {
			follow.append(button);
			setSpacing(button, 'marginLeft');
		};
		placeButton(section, insert, slug, name);
	}
}

const scanCompanyPage = () => {
	const actions = document.querySelector(PAGE_ACTIONS);
	const title = document.querySelector(PAGE_TITLE);
	if (!actions || !title) {
		return;
	}
	const link = document.querySelector(PAGE_LINK);
	const slug = (link && getSlug(link.getAttribute('href'), location.href)) ?? getSlug(location.href);
	const name = (title.getAttribute('title') || title.textContent).trim();
	const insert = (button) => {
		const follow = actions.querySelector(PAGE_FOLLOW);
		follow ? follow.after(button) : actions.prepend(button);
	};
	placeButton(actions, insert, slug, name, ['linkedout-button--classic', 'artdeco-button', 'artdeco-button--secondary', 'org-top-card-primary-actions__action']);
}

// The details pane goes first so open jobs are cached before cards need a lookup
const scan = () => {
	for (const scanner of [scanTopCard, scanAboutCompany, scanCompanyPage, scanCards]) {
		try {
			scanner();
		} catch (error) {
			console.warn('LinkedOut:', error); // Keep one broken surface from disabling the rest
		}
	}
}

// LinkedIn hydrates server-rendered markup after load and discards elements inserted before then.
// Attributes are safe to set right away, so listings are still marked immediately.
let settled = false;
const settle = () => requestIdleCallback(() => {
	settled = true;
	scheduleScan();
}, { timeout: SETTLE_TIMEOUT });

let scheduled = false;
const scheduleScan = () => {
	if (!scheduled) {
		scheduled = true;
		requestAnimationFrame(() => {
			scheduled = false;
			scan();
		});
	}
}

const applySettings = (value) => {
	settings = readSettings(value);
	document.documentElement.dataset.linkedoutDisplay = settings.display;
}

// Lookups wait until the tab is visible
document.addEventListener('visibilitychange', scheduleScan);

browser.storage.onChanged.addListener((changes, area) => {
	if (area !== 'local') {
		return;
	}
	if (changes.companies) {
		setCompanies(changes.companies.newValue ?? {});
	}
	if (changes.settings) {
		applySettings(changes.settings.newValue);
	}
	if (changes.jobs) {
		jobs = { ...changes.jobs.newValue, ...jobs };
	}
	scheduleScan();
});

browser.storage.local.get({ companies: {}, settings: {}, jobs: {} }).then((data) => {
	setCompanies(data.companies);
	applySettings(data.settings);
	jobs = data.jobs;

	new MutationObserver(scheduleScan).observe(document.documentElement, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ['href', 'componentkey', 'aria-label'],
	});
	scan();

	if (document.readyState === 'complete') {
		settle();
	}
	else {
		window.addEventListener('load', settle, { once: true });
	}
});
