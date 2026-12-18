package com.runflow2.app.data.intervals

import com.runflow2.app.data.net.Api
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path
import retrofit2.http.Query
import java.util.Base64
import java.util.concurrent.TimeUnit

@Serializable
data class IntervalsAthleteDto(
    val id: String? = null,
    val name: String? = null,
)

@Serializable
data class IntervalsActivityDto(
    val id: String? = null,
    val name: String? = null,
    val type: String? = null,
    @SerialName("start_date") val startDate: String? = null,
    @SerialName("start_date_utc") val startDateUtc: String? = null,
    @SerialName("start_date_local") val startDateLocal: String? = null,
    val timezone: String? = null,
    val distance: Double? = null,
    @SerialName("moving_time") val movingTime: Int? = null,
    @SerialName("elapsed_time") val elapsedTime: Int? = null,
    @SerialName("total_elevation_gain") val totalElevationGain: Double? = null,
    @SerialName("average_heartrate") val averageHeartrate: Double? = null,
    @SerialName("max_heartrate") val maxHeartrate: Double? = null,
    @SerialName("average_cadence") val averageCadence: Double? = null,
    val calories: Double? = null,
    @SerialName("icu_average_watts") val icuAverageWatts: Double? = null,
    @SerialName("icu_weighted_avg_watts") val icuWeightedAvgWatts: Double? = null,
    @SerialName("icu_training_load") val icuTrainingLoad: Double? = null,
    val trimp: Double? = null,
    val source: String? = null,
    @SerialName("_note") val note: String? = null,
)

@Serializable
data class IntervalsWellnessDto(
    val id: String? = null,
    val restingHR: Double? = null,
    val hrv: Double? = null,
    val sleepSecs: Double? = null,
)

@Serializable
data class IntervalsEventPayload(
    val category: String,
    @SerialName("start_date_local") val startDateLocal: String,
    val type: String,
    val name: String,
    val description: String,
    val target: String? = null,
    @SerialName("external_id") val externalId: String,
)

@Serializable
data class IntervalsEventResponse(
    val id: Long? = null,
    @SerialName("external_id") val externalId: String? = null,
    val category: String? = null,
    @SerialName("start_date_local") val startDateLocal: String? = null,
)

@Serializable
data class IntervalsSportSettingsDto(
    @SerialName("threshold_pace") val thresholdPace: Double? = null,
    @SerialName("pace_units") val paceUnits: String? = null,
    @SerialName("pace_zones") val paceZones: List<Double>? = null,
    @SerialName("pace_zone_names") val paceZoneNames: List<String>? = null,
    val ftp: Double? = null,
    @SerialName("workout_order") val workoutOrder: String? = null,
)

interface IntervalsDirectRetrofit {
    @GET("api/v1/athlete/{athleteId}")
    suspend fun getAthlete(
        @Header("Authorization") authHeader: String,
        @Path("athleteId") athleteId: String,
    ): IntervalsAthleteDto

    @GET("api/v1/athlete/{athleteId}/activities")
    suspend fun listActivities(
        @Header("Authorization") authHeader: String,
        @Path("athleteId") athleteId: String,
        @Query("oldest") oldest: String,
        @Query("newest") newest: String,
    ): List<IntervalsActivityDto>

    @GET("api/v1/athlete/{athleteId}/wellness")
    suspend fun listWellness(
        @Header("Authorization") authHeader: String,
        @Path("athleteId") athleteId: String,
        @Query("oldest") oldest: String,
        @Query("newest") newest: String,
    ): List<IntervalsWellnessDto>

    @GET("api/v1/athlete/{athleteId}/events")
    suspend fun listEvents(
        @Header("Authorization") authHeader: String,
        @Path("athleteId") athleteId: String,
        @Query("oldest") oldest: String,
        @Query("newest") newest: String,
    ): List<IntervalsEventResponse>

    @DELETE("api/v1/athlete/{athleteId}/events/{eventId}")
    suspend fun deleteEvent(
        @Header("Authorization") authHeader: String,
        @Path("athleteId") athleteId: String,
        @Path("eventId") eventId: Long,
    )

    @POST("api/v1/athlete/{athleteId}/events/bulk")
    suspend fun upsertEventsBulk(
        @Header("Authorization") authHeader: String,
        @Path("athleteId") athleteId: String,
        @Query("upsert") upsert: Boolean = true,
        @Body events: List<IntervalsEventPayload>,
    ): List<IntervalsEventResponse>

    @GET("api/v1/athlete/{athleteId}/sport-settings/{sportType}")
    suspend fun getSportSettings(
        @Header("Authorization") authHeader: String,
        @Path("athleteId") athleteId: String,
        @Path("sportType") sportType: String,
    ): IntervalsSportSettingsDto

    @PUT("api/v1/athlete/{athleteId}/sport-settings/{sportType}")
    suspend fun updateSportSettings(
        @Header("Authorization") authHeader: String,
        @Path("athleteId") athleteId: String,
        @Path("sportType") sportType: String,
        @Query("recalcHrZones") recalcHrZones: Boolean = false,
        @Body settings: IntervalsSportSettingsDto,
    ): IntervalsSportSettingsDto
}

/**
 * Standalone HTTP client talking directly to https://intervals.icu/api/v1/
 * without requiring a RunFlow backend server. Decoupled from [NetworkClient.okHttp]
 * so it works in offline/standalone mode and never leaks RunFlow Bearer tokens.
 */
object IntervalsDirectApi {
    const val BASE_URL = "https://intervals.icu/"

    fun basicAuthHeader(apiKey: String): String {
        val raw = "API_KEY:$apiKey".toByteArray(Charsets.UTF_8)
        return "Basic ${Base64.getEncoder().encodeToString(raw)}"
    }

    fun create(baseUrl: String = BASE_URL): IntervalsDirectRetrofit {
        val client = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .addInterceptor(com.runflow2.app.data.net.CleartextGuardInterceptor)
        .addNetworkInterceptor(com.runflow2.app.data.net.CleartextGuardInterceptor)
            .build()
        return Retrofit.Builder()
            .baseUrl(baseUrl)
            .client(client)
            .addConverterFactory(Api.json.asConverterFactory("application/json".toMediaType()))
            .build()
            .create(IntervalsDirectRetrofit::class.java)
    }
}
