package io.harnessy.companion.nativeapp

import org.junit.Assert.*
import org.junit.Test

class CloudTest {
    @Test fun restrictsTokensToExplicitHttpsOrigins() {
        assertEquals("https://demo.example:7443/harnessy-cloud/v1", cloudEndpoint("https://demo.example:7443/").toString())
        for (url in listOf("http://demo.example", "https://user@demo.example", "https://demo.example/x",
            "https://demo.example?x", "https://demo.example/#x", "https://demo.example/../")) assertNull(cloudEndpoint(url))
    }

    @Test fun checksOneUseInvitationsBeforeSignIn() {
        val secret = "hi_" + "x".repeat(43)
        val valid = "harnessy-cloud:v1|https://demo.example|$secret"
        assertEquals("https://demo.example" to secret, cloudInvitation(valid))
        for (invalid in listOf(null, valid + "|x", valid.replace("hi_", "hc_"),
            valid.replace("https:", "http:"), valid.replace("v1", "v2"), valid.dropLast(1),
            valid.replace("demo.example", "demo.example@bad.example"))) assertNull(cloudInvitation(invalid))
    }

    @Test fun selectionIsBoundedAndKeepsProjectOrder() {
        val state = CloudState(files = listOf("a", "b", "c"), limit = 2)
        val two = state.toggle("c").toggle("a")
        assertEquals(listOf("a", "c"), two.selected)
        assertEquals(two, two.toggle("b"))
        assertEquals(listOf("c"), two.toggle("a").toggle("other").selected)
        assertEquals(listOf("b"), state.copy(limit = 1).toggle("a").toggle("b").selected)
    }

    @Test fun pinsAreScopedAndChangeTheSubmissionKey() {
        val state = CloudState(accounts = listOf(CloudAccount("work", 0, true, false, emptyList())))
        assertEquals(state, state.choose("unknown"))
        val pinned = state.choose("work")
        assertNotEquals(state.submissionKey(), pinned.submissionKey())
        assertEquals("work", pinned.copy(busy = true).choose("").account)
        assertEquals(state, pinned.choose(""))
    }

    @Test fun cancellationEndsAtDispatch() {
        val task = CloudTask("task", "test", "file", "rev", "queued", "", "", "", 0)
        for (phase in listOf("queued", "fetching", "requesting", "verifying", "ready", "uncertain", "failed", "cancelled")) {
            val row = task.copy(status = phase)
            assertEquals(phase in listOf("queued", "fetching"), row.cancellable)
            assertEquals(phase in listOf("queued", "fetching", "requesting", "verifying"), row.active)
        }
    }
}
