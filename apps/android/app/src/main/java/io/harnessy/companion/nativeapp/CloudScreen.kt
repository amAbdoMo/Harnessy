package io.harnessy.companion.nativeapp

import android.content.ClipData
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.platform.LocalContext
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.barcode.common.Barcode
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
            var idleTicks = 0
            while (true) {
                delay(5000)
                val s = vm.state.value
                if (s.busy || s.uncertain || s.error != null || (s.preview != null && !s.preview.task.publishing)) continue
                val active = s.tasks.any { it.active } || s.accounts.any { it.pending }
                if (active || (s.accounts.isNotEmpty() && ++idleTicks >= 12)) {
                    idleTicks = 0
                    vm.sync()
                }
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
                    else PatchReview(preview, !state.busy && !state.uncertain, vm::closePreview,
                        repository = state.repository, publish = if (state.canPublish) ({ vm.publish(preview) }) else null
                    ) { vm.review(preview, it) }
                }
            }
        }
    }
}

@Composable
internal fun CloudSignIn(busy: Boolean, connect: (String, String) -> Unit) {
    val context = LocalContext.current
    var scanning by remember { mutableStateOf(false) }
    var invalid by remember { mutableStateOf(false) }
    var scanned by remember { mutableStateOf(false) }
    var url by remember { mutableStateOf("") }
    var token by remember { mutableStateOf("") }
    Column(Modifier.padding(vertical = 24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Text(stringResource(R.string.cloud_help))
        if (!scanned) {
            OutlinedButton({
                scanning = true
                invalid = false
                val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
                GmsBarcodeScanning.getClient(context, options).startScan().addOnCompleteListener { scan ->
                    scanning = false
                    if (!scan.isCanceled) {
                        val pair = cloudInvitation(if (scan.isSuccessful) scan.result.rawValue else null)
                        invalid = pair == null
                        if (pair != null) {
                            url = pair.first
                            token = pair.second
                            scanned = true
                        }
                    }
                }
            }, Modifier.fillMaxWidth().testTag("cloud_scan"), enabled = !busy && !scanning) {
                Text(stringResource(R.string.cloud_scan))
            }
        } else {
            Text(stringResource(R.string.cloud_check))
            TextButton({ token = ""; url = ""; scanned = false }) { Text(stringResource(R.string.cloud_cancel)) }
        }
        if (invalid) Text(stringResource(R.string.cloud_invalid), color = MaterialTheme.colorScheme.error)
        OutlinedTextField(url, { if (it.length <= 256) url = it }, Modifier.fillMaxWidth().testTag("cloud_url"),
            enabled = !busy && !scanning, readOnly = scanned, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            label = { Text(stringResource(R.string.cloud_origin)) })
        OutlinedTextField(token, { if (it.length <= 64) token = it }, Modifier.fillMaxWidth().testTag("cloud_token"),
            enabled = !busy && !scanning, readOnly = scanned, singleLine = true, visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            label = { Text(stringResource(R.string.cloud_token)) })
        Button({ connect(url, token); token = ""; scanned = false }, Modifier.fillMaxWidth().testTag("cloud_connect"),
            enabled = !busy && !scanning && url.isNotBlank() && token.isNotBlank()) { Text(stringResource(R.string.cloud_connect)) }
    }
}

@Composable
private fun CloudTasks(state: CloudState, vm: CloudViewModel) {
    val enabled = !state.busy && !state.uncertain
    LazyColumn(contentPadding = PaddingValues(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            if (state.accounts.isNotEmpty()) CloudAccounts(state, enabled, vm::choose)
            CloudFiles(state, enabled, vm::select)
            TextButton(vm::resolve, enabled = enabled) {
                Text(stringResource(R.string.cloud_resolve) + "  " + state.revision.take(12))
            }
            OutlinedTextField(state.draft, vm::edit, Modifier.fillMaxWidth(), minLines = 3, maxLines = 7,
                label = { Text(stringResource(R.string.cloud_draft)) }, enabled = !state.sending)
            Text(stringResource(R.string.cloud_notice), Modifier.padding(vertical = 8.dp),
                style = MaterialTheme.typography.bodySmall)
            Button(vm::submit, Modifier.fillMaxWidth(), enabled = enabled && state.revision.isNotEmpty() &&
                state.selected.isNotEmpty() && state.draft.isNotBlank()) { Text(stringResource(R.string.cloud_send)) }
        }
        item { Text(stringResource(R.string.cloud_history), style = MaterialTheme.typography.titleMedium) }
        if (state.tasks.isEmpty()) item { Text(stringResource(R.string.cloud_empty)) }
        items(state.tasks, key = { it.id }) { task ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(stringResource(task.label()), color = MaterialTheme.colorScheme.primary)
                    Text(task.title, style = MaterialTheme.typography.titleSmall)
                    Text(task.path.replace(",", ", ") + " · " + task.revision.take(12), style = MaterialTheme.typography.bodySmall)
                    Text(DateFormat.getDateTimeInstance().format(Date(task.created * 1000)), style = MaterialTheme.typography.bodySmall)
                    if (task.account.isNotBlank()) Text(stringResource(R.string.cloud_task_account, task.account),
                        style = MaterialTheme.typography.bodySmall)
                    Publication(task, state.repository)
                    if (task.reason.isNotBlank()) Text(when (task.reason) {
                        "account_unavailable" -> stringResource(R.string.cloud_account_unavailable)
                        "no_available_account" -> stringResource(R.string.cloud_none_available)
                        else -> task.reason
                    }, color = MaterialTheme.colorScheme.error)
                    if (task.cancellable) TextButton({ vm.cancel(task) }, enabled = enabled) { Text(stringResource(R.string.cloud_cancel)) }
                    if (task.status == "ready") OutlinedButton({ vm.preview(task) }, enabled = !state.busy) {
                        Text(stringResource(R.string.cloud_preview))
                    }
                }
            }
        }
    }
}

@Composable
internal fun CloudAccounts(state: CloudState, enabled: Boolean, choose: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Text(stringResource(R.string.cloud_account), style = MaterialTheme.typography.labelLarge)
    Box {
        OutlinedButton({ expanded = true }, Modifier.fillMaxWidth().testTag("cloud_account"), enabled) {
            Text(state.account.ifEmpty { stringResource(R.string.cloud_auto) })
        }
        DropdownMenu(expanded && enabled, { expanded = false }) {
            for (name in listOf("") + state.accounts.map { it.name }) {
                DropdownMenuItem(text = { Text(name.ifEmpty { stringResource(R.string.cloud_auto) }) },
                    onClick = { expanded = false; choose(name) })
            }
        }
    }
    Text(stringResource(if (state.account.isEmpty()) R.string.cloud_route else R.string.cloud_pin, state.threshold),
        style = MaterialTheme.typography.bodySmall)
    for (profile in state.accounts) {
        val status = when {
            profile.pending -> R.string.cloud_checking
            profile.windows.isEmpty() -> R.string.cloud_no_usage
            !profile.available -> R.string.cloud_blocked
            else -> null
        }
        Text(profile.name + (status?.let { " · " + stringResource(it) } ?: ""),
            Modifier.padding(top = 8.dp), style = MaterialTheme.typography.labelLarge)
        for (window in profile.windows) {
            val duration = when {
                window.minutes <= 0 -> stringResource(R.string.cloud_window)
                window.minutes % 1440 == 0 -> stringResource(R.string.cloud_days, window.minutes / 1440)
                window.minutes % 60 == 0 -> stringResource(R.string.cloud_hours, window.minutes / 60)
                else -> stringResource(R.string.cloud_minutes, window.minutes)
            }
            val reset = if (window.reset > 0) stringResource(R.string.cloud_resets,
                DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(window.reset * 1000))) else ""
            Text(stringResource(R.string.cloud_used, duration, window.used) + reset,
                style = MaterialTheme.typography.bodySmall)
            LinearProgressIndicator(progress = { window.used / 100f }, modifier = Modifier.fillMaxWidth())
        }
        if (profile.checked > 0) Text(stringResource(R.string.cloud_checked,
            DateFormat.getTimeInstance().format(Date(profile.checked * 1000))),
            style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    Spacer(Modifier.height(12.dp))
}

@Composable
internal fun CloudFiles(state: CloudState, enabled: Boolean, select: (String) -> Unit) {
    Text(stringResource(R.string.cloud_files, state.selected.size, state.limit),
        style = MaterialTheme.typography.labelLarge)
    LazyColumn(Modifier.fillMaxWidth().heightIn(max = 192.dp).testTag("cloud_files")) {
        items(state.files, key = { it }) { file ->
            val checked = file in state.selected
            val available = enabled && (state.limit == 1 || checked || state.selected.size < state.limit)
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
                .toggleable(checked, available, Role.Checkbox) { select(file) }.padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Checkbox(checked, null, enabled = available)
                Text(file, style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

@Composable
private fun Publication(task: CloudTask, repository: String) {
    val message = when (task.publication) {
        "pending", "publishing" -> stringResource(R.string.cloud_publishing)
        "created" -> "https://github.com/$repository/pull/${task.prNumber}"
        "failed" -> stringResource(R.string.cloud_pr_failed, task.prError)
        "uncertain" -> stringResource(R.string.cloud_pr_unknown, "harnessy/${task.id}")
        else -> return
    }
    SelectionContainer { Text(message, color = MaterialTheme.colorScheme.primary) }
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
internal fun PatchReview(preview: CloudPreview, enabled: Boolean, close: () -> Unit,
                         repository: String = "", publish: (() -> Unit)? = null, decide: (Boolean) -> Unit) {
    var confirm by remember(preview.task.id) { mutableStateOf(false) }
    val mayPublish = publish != null && preview.decision == "approved" && preview.task.publication in listOf("", "failed")
    if (confirm && mayPublish) AlertDialog(
        onDismissRequest = { confirm = false },
        title = { Text(stringResource(R.string.cloud_publish)) },
        text = { Text(stringResource(R.string.cloud_warning, repository, "harnessy/${preview.task.id}")) },
        dismissButton = { TextButton({ confirm = false }) { Text(stringResource(R.string.cloud_cancel)) } },
        confirmButton = { Button({ confirm = false; publish?.invoke() }, enabled = enabled,
            modifier = Modifier.testTag("confirm_publish")) { Text(stringResource(R.string.cloud_create)) } }
    )
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val chunks = remember(preview.patch) { preview.patch.chunked(4096) }
    TextButton(close) { Text(stringResource(R.string.cloud_back)) }
    LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Text(preview.task.title, style = MaterialTheme.typography.titleLarge)
            Text(preview.task.path.replace(",", ", ") + " @ " + preview.task.revision)
            Text("SHA-256 " + preview.task.sha, style = MaterialTheme.typography.bodySmall)
        }
        items(chunks) { chunk ->
            Text(chunk, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
        }
        item {
            Publication(preview.task, repository)
            if (mayPublish) OutlinedButton({ confirm = true }, Modifier.testTag("publish_patch"), enabled) {
                Text(stringResource(R.string.cloud_publish))
            }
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
