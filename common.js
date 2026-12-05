// Shared by the background script, content script, and settings page

const DEFAULT_SETTINGS = { display: 'dim', banner: true }; // display: 'dim' or 'hide'
const SLUG = /^[^/?#\s]+$/;

// Keep only current settings so retired ones drop out of storage on the next save
const readSettings = (value) => ({
	display: ['dim', 'hide'].includes(value?.display) ? value.display : DEFAULT_SETTINGS.display,
	banner: typeof value?.banner === 'boolean' ? value.banner : DEFAULT_SETTINGS.banner,
});

const normalize = (name) => name.replace(/\s+/g, ' ').trim().toLowerCase();
const nameKey = (name) => `name:${normalize(name)}`;

const getSlug = (href, base) => {
	try {
		const slug = new URL(href, base).pathname.match(/^\/(?:company|school)\/([^/]+)/)?.[1];
		return slug ? decodeURIComponent(slug).toLowerCase() : null;
	} catch {
		return null;
	}
}
