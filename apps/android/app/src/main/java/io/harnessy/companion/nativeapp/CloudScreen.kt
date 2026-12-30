package io.harnessy.companion.nativeapp

import android.content.ClipData
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.harnessy.companion.R
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun CloudScreen(goLocal: () -> Unit, vm: CloudViewModel = hiltViewModel()) {
    val state by vm.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    LifecycleStartEffect(vm) {
        val refresh = scope.launch {
            while (true) {
                delay(5000)
                val s = vm.state.value
                if (!s.busy && !s.uncertain && s.error == null && s.preview == null && s.tasks.any { it.active }) vm.sync()
            }
        }
        onStopOrDispose {
            refresh.cancel()
            vm.stop()
        }
    }
    val preview = state.preview
    BackHandler(preview != null) { vm.closePreview() }
    Scaffold(topBar = {
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = goLocal) { Text(stringResource(R.string.cloud_local)) }
            Text(stringResource(R.string.cloud_title), style = MaterialTheme.typography.titleMedium)
            if (state.repository.isNotEmpty()) TextButton(onClick = vm::disconnect) {
                Text(stringResource(R.string.cloud_disconnect))
            }
        }
    }) { padding ->
        Box(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding).imePadding(),
            contentAlignment = Alignment.TopCenter) {
            Column(Modifier.widthIn(max = 720.dp).fillMaxSize().padding(horizontal = 16.dp)) {
                if (state.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                state.error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                if (state.uncertain) Text(stringResource(R.string.cloud_unknown), color = MaterialTheme.colorScheme.error)
                if (state.repository.isEmpty()) {
                    LazyColumn { item { CloudSignIn(state.busy, vm::connect) } }
                } else {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(state.repository, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                        TextButton(onClick = vm::sync, enabled = !state.busy) { Text(stringResource(R.string.cloud_refresh)) }
                    }
                    if (preview == null) CloudTasks(state, vm)
                    else PatchReview(preview, !state.busy && !state.uncertain, vm::closePreview) { vm.review(preview, it) }
                }
            }
        }
    }
}

@Composable
internal fun CloudSignIn(busy: Boolean, connect: (String, String) -> Unit) {
    var url by remember { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    Column(Modifier.padding(vertical = 24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Text(stringResource(R.string.cloud_help))
        OutlinedTextField(url, { if (it.length <= 256) url = it }, Modifier.fillMaxWidth().testTag("cloud_url"),
            enabled = !busy, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            label = { Text(stringResource(R.string.cloud_origin)) })
        OutlinedTextField(token, { if (it.length <= 64) token = it }, Modifier.fillMaxWidth().testTag("cloud_token"),
            enabled = !busy, singleLine = true, visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            label = { Text(stringResource(R.string.cloud_token)) })
        Button({ connect(url, token); token = "" }, Modifier.fillMaxWidth().testTag("cloud_connect"),
            enabled = !busy && url.isNotBlank() && token.isNotBlank()) { Text(stringResource(R.string.cloud_connect)) }
    }
}

@Composable
private fun CloudTasks(state: CloudState, vm: CloudViewModel) {
    val enabled = !state.busy && !state.uncertain
    LazyColumn(contentPadding = PaddingValues(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            var choosing by remember { mutableStateOf(false) }
            Box {
                OutlinedButton({ choosing = true }, enabled = enabled) { Text(state.path) }
                DropdownMenu(choosing, { choosing = false }) {
                    state.files.forEach { file ->
                        DropdownMenuItem({ Text(file) }, { vm.select(file); choosing = false })
                    }
                }
            }
            TextButton(vm::resolve, enabled = enabled) {
                Text(stringResource(R.string.cloud_resolve) + "  " + state.revision.take(12))
            }
            OutlinedTextField(state.draft, vm::edit, Modifier.fillMaxWidth(), minLines = 3, maxLines = 7,
                label = { Text(stringResource(R.string.cloud_draft)) }, enabled = !state.sending)
            Text(stringResource(R.string.cloud_notice), Modifier.padding(vertical = 8.dp),
                style = MaterialTheme.typography.bodySmall)
            Button(vm::submit, Modifier.fillMaxWidth(), enabled = enabled && state.revision.isNotEmpty() &&
                state.draft.isNotBlank()) { Text(stringResource(R.string.cloud_send)) }
        }
        item { Text(stringResource(R.string.cloud_history), style = MaterialTheme.typography.titleMedium) }
        if (state.tasks.isEmpty()) item { Text(stringResource(R.string.cloud_empty)) }
        items(state.tasks, key = { it.id }) { task ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(stringResource(task.label()), color = MaterialTheme.colorScheme.primary)
                    Text(task.title, style = MaterialTheme.typography.titleSmall)
                    Text(task.path + " · " + task.revision.take(12), style = MaterialTheme.typography.bodySmall)
                    Text(DateFormat.getDateTimeInstance().format(Date(task.created * 1000)), style = MaterialTheme.typography.bodySmall)
                    if (task.reason.isNotBlank()) Text(task.reason, color = MaterialTheme.colorScheme.error)
                    if (task.cancellable) TextButton({ vm.cancel(task) }, enabled = enabled) { Text(stringResource(R.string.cloud_cancel)) }
                    if (task.status == "ready") OutlinedButton({ vm.preview(task) }, enabled = !state.busy) {
                        Text(stringResource(R.string.cloud_preview))
                    }
                }
            }
        }
    }
}

private fun CloudTask.label() = when (decision.ifEmpty { status }) {
    "approved" -> R.string.cloud_approved
    "rejected" -> R.string.cloud_declined
    "queued" -> R.string.cloud_queued
    "fetching" -> R.string.cloud_fetching
    "requesting" -> R.string.cloud_requesting
    "verifying" -> R.string.cloud_verifying
    "ready" -> R.string.cloud_ready
    "failed" -> R.string.cloud_failed
    "cancelled" -> R.string.cloud_cancelled
    else -> R.string.cloud_uncertain
}

@Composable
internal fun PatchReview(preview: CloudPreview, enabled: Boolean, close: () -> Unit, decide: (Boolean) -> Unit) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val chunks = remember(preview.patch) { preview.patch.chunked(4096) }
    TextButton(close) { Text(stringResource(R.string.cloud_back)) }
    LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Text(preview.task.title, style = MaterialTheme.typography.titleLarge)
            Text(preview.task.path + " @ " + preview.task.revision)
            Text("SHA-256 " + preview.task.sha, style = MaterialTheme.typography.bodySmall)
        }
        items(chunks) { chunk ->
            Text(chunk, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
        }
        item {
            when (preview.decision) {
                "approved" -> Button({
                    scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("patch", preview.patch))) }
                }, Modifier.testTag("copy_patch")) { Text(stringResource(R.string.cloud_copy)) }
                "" -> {
                    Text(stringResource(R.string.cloud_review))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton({ decide(false) }, Modifier.testTag("reject_patch"), enabled) { Text(stringResource(R.string.cloud_reject)) }
                        Button({ decide(true) }, Modifier.testTag("approve_patch"), enabled) { Text(stringResource(R.string.cloud_approve)) }
                    }
                }
                else -> Text(stringResource(R.string.cloud_declined))
            }
        }
    }
}
