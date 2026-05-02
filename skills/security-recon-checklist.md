---
name: security-recon-checklist
description: Defender-side security reconnaissance checklist for your OWN systems. Covers public attack surface, exposed metadata, SSL posture, header hygiene, and IOC lookup. Strict scope - only audits assets the user controls. Does not include exploit, payload, or attack tooling.
type: checklist
---

# Security Recon Checklist — Defender Edition

This skill is for auditing your OWN systems, your OWN domains, and your OWN public footprint. Do NOT use it to probe assets you do not own.

## Pre-flight

Before running any check:
- Confirm you have written authorization for every domain, IP, or username in scope.
- Document the scope in writing.
- Notify on-call so unexpected traffic does not trigger an incident.

## Public attack surface

- [ ] List every public domain you own. Include subdomains, vanity URLs, and historical domains.
- [ ] For each domain, capture the DNS records currently published.
- [ ] Check for orphan A / CNAME records pointing to abandoned cloud resources (subdomain takeover risk).
- [ ] Check certificate transparency logs for unrecognized issuer activity.

## Metadata exposure

- [ ] Scan publicly hosted documents (PDFs, images) for EXIF / author / device metadata.
- [ ] Audit static-asset bundles for source maps that leak internals.
- [ ] Review robots.txt for paths that hint at sensitive endpoints.

## TLS / header posture

- [ ] Run a TLS audit (testssl.sh or equivalent) against each public endpoint you own.
- [ ] Check HSTS, CSP, X-Frame-Options, Referrer-Policy on each endpoint.
- [ ] Confirm your certs are not about to expire.

## IOC and feeds

- [ ] Look up your domains and IPs in public IOC feeds (MISP, AbuseIPDB) — make sure you are NOT already listed.
- [ ] Subscribe to CT log feeds for your domain so cert issuance triggers an alert.

## Username / OSINT (only for your own usernames)

- [ ] Use `wotann recon plan-username <yourUsername>` to generate a list of public profile URLs that mention your handle.
- [ ] Visit each manually. Decide whether any need cleanup.
- [ ] Do NOT aggregate the results into a profile of any other person.

## Outputs

For each item, record:
1. Asset / scope.
2. Tool used (and version).
3. Date / time / operator.
4. Finding summary.
5. Action item with owner and due date.

Write the report to `security-recon-<date>.md` and store it in your private security folder.

## Out of scope

- Active exploitation of any kind.
- Probing of assets you do not own or have written authorization to test.
- Aggregating personal data on third parties.
