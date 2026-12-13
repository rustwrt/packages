/* SPDX-License-Identifier: ISC
 * Deterministic transport regression: init_fd() is allowed to finish a TLS
 * handshake synchronously. No real TLS backend or Internet access is needed.
 * Compile with ../uclient.c and ../uclient-utils.c; link against libubox/-ldl.
 */
#include <assert.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#include "../uclient-http.c"

enum handshake_mode {
	SYNC_VALID, SYNC_BAD_NAME, SYNC_BAD_CHAIN, DEFERRED_VALID,
	DEFERRED_BAD_NAME, ALLOCATION_FAILURE
};

static enum handshake_mode mode;
static unsigned int sent_bytes;
static bool identity_present_at_init;
static const struct uclient_cb callbacks;

static int fake_write(struct ustream *stream, const char *data, int len, bool more)
{
	struct ustream_ssl *ssl = container_of(stream, struct ustream_ssl, stream);
	struct uclient_http *http = container_of(ssl, struct uclient_http, ussl);

	assert(ssl->connected);
	assert(ssl->valid_cn);
	assert(http->ssl_ready);
	assert(!http->uc.error_code);
	assert(len >= 0);
	sent_bytes += len;
	return len;
}

static void fake_free(struct ustream *stream)
{
	struct ustream_ssl *ssl = container_of(stream, struct ustream_ssl, stream);
	free(ssl->peer_cn);
	ssl->peer_cn = NULL;
	ssl->ssl = NULL;
}

static void complete_handshake(struct ustream_ssl *ssl, bool valid_name)
{
	ssl->connected = true;
	/* OpenWrt 24.10 mbedTLS does not populate valid_cert, so leave it false.
	 * Its required chain verification reports errors through its callback. */
	ssl->valid_cn = identity_present_at_init && valid_name;
	ssl->notify_connected(ssl);
}

static int fake_init_fd(struct ustream_ssl *ssl, int fd,
			struct ustream_ssl_ctx *context, bool server)
{
	identity_present_at_init = ssl->peer_cn &&
		!strcmp(ssl->peer_cn, "127.0.0.1") &&
		!strcmp(ssl->peer_cn, ssl->server_name);
	if (mode == ALLOCATION_FAILURE)
		return -ENOMEM;

	ssl->ssl = ssl; /* non-NULL sentinel, never dereferenced */
	ssl->fd.fd = fd;
	ssl->stream.free = fake_free;
	ssl->stream.write = fake_write;
	ustream_init_defaults(&ssl->stream);
	if (mode == SYNC_BAD_CHAIN) {
		ssl->notify_verify_error(ssl, 1, "test: untrusted chain");
		/* Even a backend which calls connected after this must send no GET. */
		complete_handshake(ssl, true);
	} else if (mode == SYNC_VALID || mode == SYNC_BAD_NAME) {
		complete_handshake(ssl, mode == SYNC_VALID);
	}
	return 0;
}

static int fake_set_peer_cn(struct ustream_ssl *ssl, const char *name)
{
	/* The old mbedTLS setter requires an allocated session. Calling this
	 * before init_fd() is not a portable fix for synchronous completion. */
	assert(ssl->ssl);
	free(ssl->peer_cn);
	ssl->peer_cn = strdup(name);
	return ssl->peer_cn ? 0 : -ENOMEM;
}

static const struct ustream_ssl_ops fake_ops = {
	.init_fd = fake_init_fd,
	.set_peer_cn = fake_set_peer_cn,
};

static void run_case(const char *url, enum handshake_mode test_mode)
{
	struct uclient *client;
	struct uclient_http *http;
	int connected;

	mode = test_mode;
	sent_bytes = 0;
	identity_present_at_init = false;
	client = uclient_new(url, NULL, &callbacks);
	assert(client);
	http = container_of(client, struct uclient_http, uc);
	assert(!uclient_http_set_ssl_ctx(client, &fake_ops,
		(struct ustream_ssl_ctx *)&fake_ops, true));
	connected = uclient_connect(client);
	assert(identity_present_at_init);
	if (mode == ALLOCATION_FAILURE) {
		assert(connected == UCLIENT_ERROR_CONNECT);
		assert(!sent_bytes);
		uclient_free(client);
		return;
	}
	assert(!connected);
	if (mode == SYNC_BAD_NAME || mode == SYNC_BAD_CHAIN) {
		assert(client->error_code == (mode == SYNC_BAD_NAME ?
			UCLIENT_ERROR_SSL_CN_MISMATCH : UCLIENT_ERROR_SSL_INVALID_CERT));
		assert(uclient_http_set_request_type(client, "GET") < 0);
		assert(!sent_bytes);
		uclient_free(client);
		return;
	}
	assert(!client->error_code);
	assert(!uclient_http_set_request_type(client, "GET"));
	assert(!uclient_request(client));
	if (mode == DEFERRED_VALID || mode == DEFERRED_BAD_NAME) {
		assert(!sent_bytes);
		assert(http->request_pending);
		complete_handshake(&http->ussl, mode == DEFERRED_VALID);
	}
	if (mode == DEFERRED_BAD_NAME) {
		assert(client->error_code == UCLIENT_ERROR_SSL_CN_MISMATCH);
		assert(!sent_bytes);
	} else {
		assert(!client->error_code);
		assert(sent_bytes > 0);
		assert(http->state == HTTP_STATE_REQUEST_DONE);
	}
	assert(!http->request_pending);
	uclient_free(client);
}

int main(void)
{
	struct sockaddr_in address = {
		.sin_family = AF_INET,
		.sin_addr.s_addr = htonl(INADDR_LOOPBACK),
	};
	socklen_t length = sizeof(address);
	char url[128];
	int listener;

	assert(!uloop_init());
	listener = socket(AF_INET, SOCK_STREAM, 0);
	assert(listener >= 0);
	assert(!bind(listener, (struct sockaddr *)&address, sizeof(address)));
	assert(!listen(listener, 16));
	assert(!getsockname(listener, (struct sockaddr *)&address, &length));
	snprintf(url, sizeof(url), "https://127.0.0.1:%u/watch", ntohs(address.sin_port));
	for (enum handshake_mode test = SYNC_VALID; test <= ALLOCATION_FAILURE; test++)
		run_case(url, test);
	close(listener);
	uloop_done();
	puts("TLS initialization/verification ordering: 6 cases passed");
	return 0;
}
