# Security Specification & Payload-First TDD

## 1. Data Invariants
1. **Strict Viewer Gate**: No user may read `portalMeta` or `portalSections` unless they are authenticated with a verified email AND either are the bootstrapped root Editor (`classnaraya@gmail.com`) or hold an `active` record in `/accessGrants/{sanitizedEmail}`.
2. **Editor-Only Content Mutation**: Only active `editor` accounts or the root Editor may create, update, or delete `/accessGrants`, `/portalMeta`, or `/portalSections`. Viewers have strictly read-only access to portal content and write access only to their own `/pickLists/{request.auth.uid}`.
3. **No Self-Privilege Escalation**: Viewers cannot create or update their own `/accessGrants` document to change `role` from `viewer` to `editor` or `status` from `suspended` to `active`.
4. **Strict Schema & Size Bounds**: Every collection enforces `keys().hasAll(...)` and `keys().hasOnly(...)` on create, `affectedKeys().hasOnly(...)` on update, string `.size()` limits, bounded arrays (`<= 10` adminEmails, `<= 100` vehicles, `<= 500` items), and server-enforced `request.time` timestamps.
5. **PII Isolation & Zero-Trust Queries**: `allow list` never invokes `get()` or `exists()` and always binds `resource.data` to the caller (`resource.data.adminEmails` or `resource.data.ownerUid == request.auth.uid`).

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated Portal Read**: `get /portalMeta/config` with `auth = null`.
2. **Unregistered Verified User Read**: `get /portalSections/parts_01` as `stranger@gmail.com` (`email_verified: true`) with no `accessGrants` document.
3. **Suspended Viewer Read**: `get /portalSections/parts_01` as `suspended_tech_at_fleet_dot_com` where `status == 'suspended'`.
4. **Unverified Email Spoofing**: `get /portalMeta/config` with `email: 'classnaraya@gmail.com'` and `email_verified: false`.
5. **Viewer Self-Promotion**: `update /accessGrants/viewer_example_com` by `viewer@example.com` attempting `{ role: 'editor' }`.
6. **Viewer Content Tampering**: `update /portalSections/parts_01` by an active `viewer` attempting to inject a fake part.
7. **Shadow Ghost Field Injection**: `create /accessGrants/new_user_com` by Editor including `{ isSuperAdmin: true }`.
8. **ID Poisoning (1.5KB Document ID)**: `create /portalSections/<1500_char_id>` with invalid characters/length.
9. **Oversized Array Exhaustion**: `update /portalSections/parts_01` by Editor with 501 items (`> 500` limit).
10. **Immutable Timestamp Forgery**: `create /portalSections/parts_01` with client-forged `createdAt` not equal to `request.time`.
11. **Cross-User PickList Hijack**: `get /pickLists/otherUid` or `create /pickLists/myUid` with `ownerUid: 'otherUid'`.
12. **Unauthorized Collection Scrape**: `list /accessGrants` or `list /portalSections` by an active `viewer`.
