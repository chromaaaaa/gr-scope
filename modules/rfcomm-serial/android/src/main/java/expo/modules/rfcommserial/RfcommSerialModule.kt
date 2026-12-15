package expo.modules.rfcommserial

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID

/**
 * Classic Bluetooth serial (RFCOMM / SPP) for ELM327 adapters.
 *
 * Moves bytes and nothing else: no OBD logic lives here. Every command that reaches `write`
 * has already passed the read-only gate in JavaScript.
 */
class RfcommSerialModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private var socket: BluetoothSocket? = null
  private var input: InputStream? = null
  private var output: OutputStream? = null
  private var reader: Thread? = null

  @Volatile
  private var closing = false

  private val adapter: BluetoothAdapter?
    get() = (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

  override fun definition() = ModuleDefinition {
    Name("RfcommSerial")

    Events("onData", "onClosed")

    AsyncFunction<Boolean>("isEnabled") {
      adapter?.isEnabled == true
    }

    AsyncFunction<List<Map<String, String>>>("pairedDevices") {
      requireConnectPermission()
      val bt = adapter ?: throw RfcommException("Dieses Gerät hat kein Bluetooth.")
      @SuppressLint("MissingPermission")
      val devices = bt.bondedDevices.orEmpty()
      devices
        .map { mapOf("address" to it.address, "name" to (it.name ?: it.address)) }
        .sortedBy { it["name"]?.lowercase() }
    }

    AsyncFunction("connect") Coroutine { address: String ->
      withContext(Dispatchers.IO) { openSocket(address) }
    }

    AsyncFunction("write") Coroutine { data: String ->
      withContext(Dispatchers.IO) {
        val out = output ?: throw RfcommException("Nicht verbunden.")
        try {
          out.write(data.toByteArray(Charsets.ISO_8859_1))
          out.flush()
        } catch (e: IOException) {
          throw RfcommException("Senden fehlgeschlagen: ${e.message}")
        }
      }
    }

    AsyncFunction("disconnect") {
      closeSocket(notify = false)
    }

    OnDestroy {
      closeSocket(notify = false)
    }
  }

  private fun requireConnectPermission() {
    val needed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      Manifest.permission.BLUETOOTH_CONNECT
    } else {
      Manifest.permission.BLUETOOTH
    }
    if (context.checkSelfPermission(needed) != PackageManager.PERMISSION_GRANTED) {
      throw RfcommException("Bluetooth-Berechtigung fehlt.")
    }
  }

  @SuppressLint("MissingPermission")
  private fun openSocket(address: String) {
    requireConnectPermission()
    closeSocket(notify = false)

    val bt = adapter ?: throw RfcommException("Dieses Gerät hat kein Bluetooth.")
    if (!bt.isEnabled) throw RfcommException("Bluetooth ist ausgeschaltet.")
    if (!BluetoothAdapter.checkBluetoothAddress(address)) throw RfcommException("Ungültige Adresse.")

    val device = bt.getRemoteDevice(address)
    bt.cancelDiscovery()

    // Different clones answer to different socket types. Try the standard one first.
    val attempts = listOf<() -> BluetoothSocket>(
      { device.createRfcommSocketToServiceRecord(SPP_UUID) },
      { device.createInsecureRfcommSocketToServiceRecord(SPP_UUID) },
      {
        // Last resort used by many OBD apps: RFCOMM channel 1 through a hidden method.
        val m = device.javaClass.getMethod("createRfcommSocket", Int::class.javaPrimitiveType)
        m.invoke(device, 1) as BluetoothSocket
      },
    )

    var lastError: Exception? = null
    for (make in attempts) {
      var candidate: BluetoothSocket? = null
      try {
        candidate = make()
        candidate.connect()
        socket = candidate
        input = candidate.inputStream
        output = candidate.outputStream
        closing = false
        startReader(candidate.inputStream)
        return
      } catch (e: Exception) {
        lastError = e
        try {
          candidate?.close()
        } catch (_: IOException) {
        }
      }
    }
    throw RfcommException(
      "Verbindung zum Adapter fehlgeschlagen (${lastError?.message ?: "unbekannt"}). " +
        "Ist er in den Android-Einstellungen gekoppelt und die Zündung an?",
    )
  }

  private fun startReader(stream: InputStream) {
    val t = Thread {
      val buffer = ByteArray(1024)
      try {
        while (true) {
          val n = stream.read(buffer)
          if (n < 0) break
          if (n > 0) {
            sendEvent("onData", mapOf("data" to String(buffer, 0, n, Charsets.ISO_8859_1)))
          }
        }
      } catch (_: IOException) {
        // Socket closed or connection lost; handled below.
      }
      if (!closing) {
        closeSocket(notify = false)
        sendEvent("onClosed", mapOf("reason" to "Verbindung zum Adapter verloren"))
      }
    }
    t.name = "rfcomm-reader"
    t.isDaemon = true
    reader = t
    t.start()
  }

  private fun closeSocket(notify: Boolean) {
    closing = true
    try {
      input?.close()
    } catch (_: IOException) {
    }
    try {
      output?.close()
    } catch (_: IOException) {
    }
    try {
      socket?.close()
    } catch (_: IOException) {
    }
    input = null
    output = null
    socket = null
    reader = null
    if (notify) sendEvent("onClosed", mapOf("reason" to "Getrennt"))
  }

  companion object {
    /** Serial Port Profile, the standard UUID every ELM327 clone uses. */
    private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
  }
}

internal class RfcommException(message: String) : CodedException(message)
