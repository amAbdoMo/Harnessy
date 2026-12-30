package io.harnessy.companion.nativeapp

import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CloudScreenTest {
    @Rule @JvmField val compose = createComposeRule()

    @Test fun signInWithoutAPcClearsTheToken() {
        var submitted = ""
        compose.setContent { CloudSignIn(false) { _, token -> submitted = token } }
        compose.onNodeWithTag("cloud_scan").assertIsDisplayed()
        compose.onNodeWithTag("cloud_connect").assertIsNotEnabled()
        compose.onNodeWithTag("cloud_url").performTextInput("https://example.org")
        compose.onNodeWithTag("cloud_token").performTextInput("fixture")
        compose.onNodeWithTag("cloud_connect").performClick()
        compose.runOnIdle { assertEquals("fixture", submitted) }
        compose.onNodeWithTag("cloud_connect").assertIsNotEnabled()
    }

    @Test fun usageAndAccountSelection() {
        val response = org.json.JSONObject("""{"accounts":[{"name":"work","checked":123,"pending":false,
            "available":true,"windows":[{"used":42,"minutes":300,"reset":2000000000}]}]}""")
        val state = mutableStateOf(CloudState(accounts = cloudAccounts(response)))
        compose.setContent {
            androidx.compose.foundation.layout.Column {
                CloudAccounts(state.value, true) { state.value = state.value.choose(it) }
            }
        }
        compose.onNodeWithText("42%", substring = true).assertIsDisplayed()
        compose.onNodeWithTag("cloud_account").performClick()
        compose.onNode(hasText("work") and hasClickAction()).performClick()
        compose.runOnIdle { assertEquals("work", state.value.account) }
    }

    @Test fun multiFileSelectionEnforcesTheLimit() {
        val state = mutableStateOf(CloudState(files = listOf("a.js", "b.js", "c.js"), limit = 2))
        compose.setContent {
            CloudFiles(state.value, true) { state.value = state.value.toggle(it) }
        }
        compose.onNodeWithText("a.js").performClick()
        compose.onNodeWithText("b.js").performClick()
        compose.onNodeWithText("c.js").assertIsNotEnabled()
        compose.onNodeWithText("a.js").performClick()
        compose.onNodeWithText("c.js").performClick()
        compose.runOnIdle { assertEquals(listOf("b.js", "c.js"), state.value.selected) }
    }

    @Test fun publishingIsSeparateFromApproval() {
        var count = 0
        val task = CloudTask("id", "Task", "first.js,second.js", "rev", "ready", "approved", "hash", "", 0)
        compose.setContent {
            androidx.compose.foundation.layout.Column {
                PatchReview(CloudPreview(task, "+change", "approved"), true, {}, "demo/gallery", { count++ }) {}
            }
        }
        compose.onNodeWithTag("publish_patch").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(0, count) }
        compose.onNodeWithTag("confirm_publish").performClick()
        compose.runOnIdle { assertEquals(1, count) }
    }

    @Test fun onlyApprovedPatchHasAnExportAction() {
        val task = CloudTask("id", "Task", "demo.js", "rev", "ready", "", "hash", "", 0)
        val review = mutableStateOf(CloudPreview(task, "+change", ""))
        compose.setContent {
            androidx.compose.foundation.layout.Column {
                PatchReview(review.value, true, {}) {
                    review.value = review.value.copy(decision = if (it) "approved" else "rejected")
                }
            }
        }
        compose.onNodeWithTag("copy_patch").assertDoesNotExist()
        compose.onNodeWithTag("approve_patch").performScrollTo().performClick()
        compose.onNodeWithTag("copy_patch").assertExists()
        compose.onNodeWithTag("reject_patch").assertDoesNotExist()
        compose.runOnIdle { review.value = review.value.copy(decision = "rejected") }
        compose.onNodeWithTag("copy_patch").assertDoesNotExist()
    }
}
