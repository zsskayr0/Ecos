package app.ecos.client

import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import android.content.res.Configuration
import android.graphics.Color
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  private val compartilhar by lazy { CompartilharBridge(applicationContext) }
  private val cofreSenha by lazy { CofreSenhaBridge(this) }
  private val push by lazy { PushBridge(this) }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    barraDeStatusFixa()
    compartilhar.receber(intent)
    push.receber(intent)
  }

  /** A barra de status fica fixa em cima: o app começa abaixo dela, em vez de passar por baixo. */
  private fun barraDeStatusFixa() {
    val escuro = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    val fundo = if (escuro) Color.BLACK else Color.parseColor("#EEF3FA")
    val raiz = findViewById<View>(android.R.id.content)
    window.decorView.setBackgroundColor(fundo)
    WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightStatusBars = !escuro
    ViewCompat.setOnApplyWindowInsetsListener(raiz) { v, insets ->
      val barra = insets.getInsets(WindowInsetsCompat.Type.statusBars())
      v.setPadding(0, barra.top, 0, 0)
      insets
    }
    ViewCompat.requestApplyInsets(raiz)
  }

  // `singleTask`: compartilhar de novo com o app já aberto chega aqui, não em onCreate.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    compartilhar.receber(intent)
    push.receber(intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    compartilhar.anexar(webView)
    webView.addJavascriptInterface(compartilhar, "EcosCompartilhar")
    cofreSenha.anexar(webView)
    webView.addJavascriptInterface(cofreSenha, "EcosCofreSenha")
    push.anexar(webView)
    webView.addJavascriptInterface(push, "EcosPush")
  }
}
