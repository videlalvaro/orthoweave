# Security Policy

## Supported Versions

Security fixes are provided for the latest published minor release.

## Reporting A Vulnerability

Report vulnerabilities through a private GitHub security advisory:

<https://github.com/videlalvaro/orthoweave/security/advisories/new>

Do not include exploit details, private data, or credentials in a public issue. Include the affected version, impact, reproduction steps, and any suggested mitigation.

## Scope

Relevant reports include malformed graph input that escapes validation, denial-of-service behavior beyond the documented resource risks, unsafe dependency behavior, and unintended filesystem, network, subprocess, or data-disclosure behavior.

Orthoweave performs CPU- and memory-intensive in-process layout. Callers remain responsible for graph-size limits, execution isolation, and authorization around any service that accepts untrusted graphs.