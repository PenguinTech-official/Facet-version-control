/** A site pattern for proxy rules: example.com (and its subdomains), *.example.com, or *. */
export const SITE_PATTERN = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$|^\*$/i
