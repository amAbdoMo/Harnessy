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
        compose.onNodeWithTag("cloud_connect").assertIsNotEnabled()
        compose.onNodeWithTag("cloud_url").performTextInput("https://example.org")
        compose.onNodeWithTag("cloud_token").performTextInput("fixture")
        compose.onNodeWithTag("cloud_connect").performClick()
        compose.runOnIdle { assertEquals("fixture", submitted) }
        compose.onNodeWithTag("cloud_connect").assertIsNotEnabled()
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
