const COLLAPSED_COUNT = 8;

const list = document.getElementById('companies');
const filter = document.getElementById('filter');
const more = document.getElementById('more');
const statusText = document.getElementById('status');
const file = document.getElementById('file');
const bannerToggle = document.getElementById('banner');

let companies = {};
let settings = { ...DEFAULT_SETTINGS };
let expanded = false;

const keyOf = (company) => company.slug || nameKey(company.name);

const renderSettings = () => {
	for (const radio of document.querySelectorAll('input[name="display"]')) {
		radio.checked = radio.value === settings.display;
	}
	bannerToggle.checked = settings.banner;
}

const renderCompanies = () => {
	const query = normalize(filter.value);
	const entries = Object.entries(companies)
		.filter(([, company]) => !query || normalize(company.name).includes(query) || company.slug?.includes(query))
		.sort(([, a], [, b]) => a.name.localeCompare(b.name));

	// Searches always show every match so the collapsed list never hides a result
	const collapsible = !query && entries.length > COLLAPSED_COUNT;
	more.hidden = !collapsible;
	more.textContent = expanded ? 'Show less' : 'Show all';
	more.setAttribute('aria-expanded', String(expanded));
	const shown = collapsible && !expanded ? entries.slice(0, COLLAPSED_COUNT) : entries;

	document.getElementById('count').textContent = `(${Object.keys(companies).length})`;
	document.getElementById('empty').hidden = Object.keys(companies).length > 0;
	list.replaceChildren(...shown.map(([key, company]) => {
		const item = document.createElement('li');
		const info = document.createElement('div');
		info.className = 'company';

		const name = document.createElement(company.slug ? 'a' : 'span');
		name.textContent = company.name;
		if (company.slug) {
			name.href = `https://www.linkedin.com/company/${encodeURIComponent(company.slug)}/`;
			name.target = '_blank';
			name.rel = 'noopener';
		}

		const detail = document.createElement('small');
		const added = company.added ? ` · blocked ${new Date(company.added).toLocaleDateString()}` : '';
		detail.textContent = (company.slug || 'Matched by name only') + added;
		info.append(name, detail);

		const unblock = document.createElement('button');
		unblock.type = 'button';
		unblock.className = 'unblock';
		unblock.textContent = 'Unblock';
		unblock.addEventListener('click', () => {
			const next = { ...companies };
			delete next[key];
			browser.storage.local.set({ companies: next });
		});

		item.append(info, unblock);
		return item;
	}));
}

const saveSettings = (change) => {
	settings = readSettings({ ...settings, ...change });
	browser.storage.local.set({ settings });
}

// Accept exported files, plain arrays, or maps of companies
const parseImport = (data) => {
	const entries = Array.isArray(data) ? data : Object.values(data?.companies ?? data ?? {});
	const valid = {};
	for (const entry of entries) {
		const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
		const slug = typeof entry?.slug === 'string' && SLUG.test(entry.slug) ? entry.slug.toLowerCase() : null;
		if (name) {
			const company = { slug, name, added: Number.isFinite(entry.added) ? entry.added : Date.now() };
			valid[keyOf(company)] = company;
		}
	}
	return valid;
}

document.querySelectorAll('input[name="display"]').forEach((radio) => {
	radio.addEventListener('change', () => saveSettings({ display: radio.value }));
});
bannerToggle.addEventListener('change', () => saveSettings({ banner: bannerToggle.checked }));
filter.addEventListener('input', renderCompanies);
more.addEventListener('click', () => {
	expanded = !expanded;
	renderCompanies();
});

document.getElementById('export').addEventListener('click', () => {
	const data = { app: 'LinkedOut', version: 1, exported: new Date().toISOString(), companies };
	const link = document.createElement('a');
	link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, '\t')], { type: 'application/json' }));
	link.download = `linkedout-${new Date().toISOString().slice(0, 10)}.json`;
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 1000);
	const count = Object.keys(companies).length;
	statusText.textContent = `Exported ${count} ${count === 1 ? 'organization' : 'organizations'}.`;
});

document.getElementById('import').addEventListener('click', () => file.click());
file.addEventListener('change', async () => {
	const [selected] = file.files;
	file.value = '';
	if (!selected) {
		return;
	}
	try {
		const imported = parseImport(JSON.parse(await selected.text()));
		const added = Object.keys(imported).filter((key) => !companies[key]).length;
		await browser.storage.local.set({ companies: { ...imported, ...companies } });
		statusText.textContent = `Imported ${added} new ${added === 1 ? 'organization' : 'organizations'}.`;
	} catch {
		statusText.textContent = 'Failed to import block list.';
	}
});

browser.storage.onChanged.addListener((changes, area) => {
	if (area === 'local' && changes.companies) {
		companies = changes.companies.newValue ?? {};
		renderCompanies();
	}
	if (area === 'local' && changes.settings) {
		settings = readSettings(changes.settings.newValue);
		renderSettings();
	}
});

browser.storage.local.get({ companies: {}, settings: {} }).then((data) => {
	companies = data.companies;
	settings = readSettings(data.settings);
	renderSettings();
	renderCompanies();
});
