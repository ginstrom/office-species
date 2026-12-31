'use strict';
// A self-signed certificate for 127.0.0.1, for stand-in HTTPS servers in tests and demos (web-push speaks only
// HTTPS). The key is public here, so it protects nothing, and nothing may be told to trust it.

const cert = `-----BEGIN CERTIFICATE-----
MIIBbzCCARWgAwIBAgIUForFSrVLL3aHb/ECpl4OPzAvLrEwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJMTI3LjAuMC4xMCAXDTI2MTIzMTEyNTc0OFoYDzIxMjYxMjA3
MTI1NzQ4WjAUMRIwEAYDVQQDDAkxMjcuMC4wLjEwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAAQetEuFAQxYh0EI+U6/9jI3LC40sour3EECGW79z9NMYITNSSzZYo+h
bWN5Fmnqj22oclo28ie4fJhWYnW+e+1Ho0MwQTAdBgNVHQ4EFgQUbF3IOr5TzPJD
qQ3ENTLhQferL54wDwYDVR0TAQH/BAUwAwEB/zAPBgNVHREECDAGhwR/AAABMAoG
CCqGSM49BAMCA0gAMEUCIQCndMthqvyUz7F8Gs+uQCHRR2f8H2IFufJiX0c3DPkk
LgIgFUl4XASWfXEj3shh5VasYc3jGZv/5G+LZxyi3CkBg98=
-----END CERTIFICATE-----
`;
const key = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgODbgkCPTH/WQ/LCy
zff1FAwwh/gRm+U0xrXavsKTvQyhRANCAAQetEuFAQxYh0EI+U6/9jI3LC40sour
3EECGW79z9NMYITNSSzZYo+hbWN5Fmnqj22oclo28ie4fJhWYnW+e+1H
-----END PRIVATE KEY-----
`;

module.exports = { cert, key };
