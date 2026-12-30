package io.harnessy.companion.nativeapp

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.harnessy.companion.R
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton
import okio.ByteString.Companion.encodeUtf8
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

internal fun cloudEndpoint(origin: String): HttpUrl? {
    val url = origin.toHttpUrlOrNull() ?: return null
    if (!url.isHttps || url.username.isNotEmpty() || url.password.isNotEmpty() ||
        url.encodedPath != "/" || url.query != null || url.fragment != null ||
        !Regex("https://[A-Za-z0-9.-]+(:[0-9]+)?/?").matches(origin)) return null
    return url.newBuilder().encodedPath("/harnessy-cloud/v1").build()
}

internal data class CloudTask(
    val id: String, val title: String, val path: String, val revision: String, val status: String,
    val decision: String, val sha: String, val reason: String, val created: Long,
) {
    val active get() = status in setOf("queued", "fetching", "requesting", "verifying")
    val cancellable get() = status == "queued" || status == "fetching"
}

internal data class CloudPreview(val task: CloudTask, val patch: String, val decision: String)

internal data class CloudState(
    val repository: String = "", val files: List<String> = emptyList(), val tasks: List<CloudTask> = emptyList(),
    val revision: String = "", val path: String = "", val draft: String = "", val busy: Boolean = false,
    val error: Int? = null, val preview: CloudPreview? = null, val uncertain: Boolean = false,
    val sending: Boolean = false,
)

private class ApiError(val label: Int) : IOException()

@Singleton
internal class CloudTransport @Inject constructor() {
    private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).callTimeout(22, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()

    suspend fun post(url: HttpUrl, token: String, body: JSONObject): JSONObject = suspendCancellableCoroutine { result ->
        val request = Request.Builder().url(url).header("Authorization", "Bearer $token")
            .post(body.toString().toRequestBody("application/json".toMediaType())).build()
        val call = client.newCall(request)
        result.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = result.resumeWithException(e)
            override fun onResponse(call: Call, response: Response) {
                val parsed = runCatching {
                    response.use {
                        if (it.code == 401) throw ApiError(R.string.cloud_auth)
                        val source = requireNotNull(it.body).source()
                        require(!source.request(524289))
                        val json = JSONObject(source.readUtf8())
                        if (!it.isSuccessful) {
                            if (it.code != 400) throw IOException()
                            throw ApiError(when (json.optString("error")) {
                                "github_unavailable", "refresh_revision" -> R.string.cloud_git_error
                                "review_conflict" -> R.string.cloud_conflict
                                else -> R.string.cloud_error
                            })
                        }
                        json
                    }
                }
                result.resumeWith(parsed)
            }
        })
    }
}

@HiltViewModel
internal class CloudViewModel @Inject constructor(private val transport: CloudTransport) : ViewModel() {
    private val data = MutableStateFlow(CloudState())
    val state = data.asStateFlow()
    private var credentials: Pair<HttpUrl, String>? = null
    private var request: Job? = null
    private var mutating = false
    private var pending: Pair<List<String>, String>? = null

    fun connect(url: String, token: String) {
        val endpoint = cloudEndpoint(url.trim())
        if (endpoint == null || !Regex("hc_[a-zA-Z0-9_-]{43}").matches(token.trim())) {
            data.value = CloudState(error = R.string.cloud_auth)
            return
        }
        credentials = endpoint to token.trim()
        sync()
    }

    fun stop() {
        request?.cancel()
        request = null
        val unknown = mutating || data.value.uncertain
        mutating = false
        data.value = data.value.copy(busy = false, sending = false, uncertain = unknown)
    }

    fun disconnect() {
        stop()
        pending = null
        credentials = null
        data.value = CloudState()
    }

    fun select(path: String) { data.value = data.value.copy(path = path) }
    fun edit(value: String) { if (value.toByteArray().size <= 4096) data.value = data.value.copy(draft = value) }
    fun closePreview() { data.value = data.value.copy(preview = null) }

    private fun send(action: String, fields: JSONObject = JSONObject(), mutation: Boolean = false,
                     complete: (JSONObject) -> Unit) {
        val (url, token) = credentials ?: return
        if (data.value.busy || (mutation && data.value.uncertain)) return
        mutating = mutation
        data.value = data.value.copy(busy = true, sending = action == "submit", error = null)
        request = viewModelScope.launch {
            try {
                val response = transport.post(url, token, fields.put("action", action))
                data.value = data.value.copy(busy = false, sending = false)
                mutating = false
                complete(response)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (e: Exception) {
                mutating = false
                if (action == "sync" && data.value.repository.isEmpty()) credentials = null
                data.value = data.value.copy(busy = false, sending = false, error = (e as? ApiError)?.label ?: R.string.cloud_network,
                    uncertain = data.value.uncertain || (mutation && e !is ApiError))
            }
        }
    }

    fun sync() = send("sync") { json ->
        val fileArray = json.getJSONArray("files")
        val files = List(fileArray.length()) { fileArray.getString(it) }
        val rows = json.getJSONArray("tasks")
        val tasks = List(rows.length()) { i ->
            val row = rows.getJSONObject(i)
            fun optional(field: String) = if (row.isNull(field)) "" else row.getString(field)
            CloudTask(row.getString("id"), row.getString("title"), row.getString("path"),
                row.getString("revision"), row.getString("status"), optional("decision"),
                optional("patch_sha256"), optional("reason"), row.getLong("created"))
        }
        val old = data.value
        data.value = old.copy(repository = json.getString("repository"), files = files, tasks = tasks,
            path = old.path.takeIf { it in files } ?: files.first(), uncertain = false,
            preview = old.preview?.let { p -> tasks.find { it.id == p.task.id && it.sha == p.task.sha }
                ?.let { CloudPreview(it, p.patch, it.decision) } })
    }

    fun resolve() {
        data.value = data.value.copy(revision = "")
        send("head") { data.value = data.value.copy(revision = it.getString("revision")) }
    }

    fun submit() {
        val s = data.value
        if (s.draft.isBlank() || s.path !in s.files || !Regex("[0-9a-f]{40}").matches(s.revision)) return
        val fields = listOf(s.path, s.draft, s.revision)
        val key = pending?.takeIf { it.first == fields }?.second ?: UUID.randomUUID().toString().replace("-", "")
        pending = fields to key
        send("submit", JSONObject().put("request", key)
            .put("instruction", s.draft).put("path", s.path).put("revision", s.revision), true) {
            it.getString("id")
            pending = null
            edit("")
            sync()
        }
    }

    fun cancel(task: CloudTask) = send("cancel", JSONObject().put("id", task.id), true) { sync() }

    fun preview(task: CloudTask) = send("preview", JSONObject().put("id", task.id)) {
        val patch = it.getString("patch")
        val hash = patch.encodeUtf8().sha256().hex()
        require(it.getString("id") == task.id && hash == task.sha && it.getString("sha") == hash)
        data.value = data.value.copy(preview = CloudPreview(task, patch,
            if (it.isNull("decision")) "" else it.getString("decision")))
    }

    fun review(preview: CloudPreview, approve: Boolean) {
        if (data.value.preview != preview || preview.decision.isNotEmpty()) return
        send("review", JSONObject().put("id", preview.task.id).put("sha", preview.task.sha)
            .put("decision", if (approve) "approved" else "rejected"), true) {
            closePreview()
            sync()
        }
    }
}
