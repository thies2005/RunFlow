package com.runflow2.app.data.sync

import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.ProfileEntity
import com.runflow2.app.data.net.ActivityDto
import com.runflow2.app.data.net.ActivityStreamsDto
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.CreateActivityRequest
import com.runflow2.app.data.net.UpdateProfileRequest
import com.runflow2.app.data.net.UserDto
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

/** Server enum: RUN, VIRTUAL_RIDE, RIDE, WALK, HIKE, SWIM, WORKOUT, OTHER. */
fun serverTypeFromLocal(localType: String): String = if (localType == "STRENGTH") "WORKOUT" else localType

fun localTypeFromServer(serverType: String?): String = when (serverType?.uppercase()) {
    "RUN", "RIDE", "VIRTUAL_RIDE", "WALK", "HIKE", "SWIM", "WORKOUT", "OTHER" -> serverType.uppercase()
    else -> "OTHER"
}

fun ActivityEntity.toCreateRequest(): CreateActivityRequest {
    val decodedStreams = streams()
    val elapsedTimeSec = maxOf(
        movingTimeSec,
        decodedStreams?.time?.lastOrNull()?.takeIf { it in 0.0..Int.MAX_VALUE.toDouble() }?.toInt() ?: movingTimeSec,
    )
    return CreateActivityRequest(
        source = when {
            !hcRecordId.isNullOrBlank() -> "HEALTH_CONNECT"
            !intervalsActivityId.isNullOrBlank() -> "INTERVALS_ICU"
            else -> "RUNFLOW"
        },
        name = name,
        type = serverTypeFromLocal(type),
        startDate = Api.formatUtcDate(startDate),
        timezone = ZoneId.systemDefault().id,
        distance = distanceMeters,
        movingTime = movingTimeSec,
        elapsedTime = elapsedTimeSec,
        averageHr = averageHr,
        maxHr = maxHr,
        averageCadence = averageCadence,
        totalElevation = totalElevation,
        hasHeartrate = averageHr != null,
        // device-measured/-estimated burn rides along; the server keeps it when
        // non-zero instead of recomputing from its own HR/MET model
        calories = calories?.toDouble(),
        averageWatts = averageWatts,
        npWatts = npWatts,
        trainingType = trainingType,
        notes = notes,
        // Streams ride along so the server (and web) can chart phone-recorded runs
        // and recompute HR-zone times; the zod schema accepts the same shape.
        streams = decodedStreams,
    )
}

/** Decodes the cached streams JSON (server field names). Null when absent or corrupt. */
fun ActivityEntity.streams(): ActivityStreamsDto? = streamsJson?.let { json ->
    runCatching { Api.json.decodeFromString(ActivityStreamsDto.serializer(), json) }.getOrNull()
}

/** Serializes streams in the server's wire format, dropping empty time series. */
fun ActivityStreamsDto.toJsonOrNull(): String? =
    if (time.isEmpty()) null
    else runCatching { Api.json.encodeToString(ActivityStreamsDto.serializer(), this) }.getOrNull()

/**
 * Apply a server activity onto the local row. The server wins for all
 * training metrics; local-only data (route, laps) is preserved because the
 * list endpoint does not return it.
 */
fun ActivityDto.mergeInto(existing: ActivityEntity?, now: Long): ActivityEntity {
    val local = existing ?: ActivityEntity(
        id = this.id,
        name = "",
        type = "RUN",
        startDate = 0L,
        distanceMeters = 0.0,
        movingTimeSec = 0,
        averageHr = null,
        maxHr = null,
        averageCadence = null,
        totalElevation = 0.0,
        calories = null,
        trimp = 0.0,
        trainingType = null,
        estimatedVdot = null,
        routeJson = null,
        lapsJson = null,
    )
    return local.copy(
        serverId = this.id,
        stravaId = this.stravaId?.takeIf { (it.toLongOrNull() ?: 0L) > 0L },
        updatedAt = now,
        dirty = false,
        name = this.name ?: local.name,
        type = localTypeFromServer(this.type),
        startDate = Api.parseInstant(this.startDate) ?: local.startDate,
        distanceMeters = this.distance,
        movingTimeSec = this.movingTime,
        averageHr = this.averageHr ?: local.averageHr,
        maxHr = this.maxHr ?: local.maxHr,
        averageCadence = this.averageCadence ?: local.averageCadence,
        totalElevation = this.totalElevation,
        calories = this.calories?.toInt() ?: local.calories,
        trimp = this.trimp ?: local.trimp,
        trainingType = this.trainingType ?: local.trainingType,
        estimatedVdot = this.estimatedVdot ?: local.estimatedVdot,
        hrZone1Sec = this.hrZone1Time,
        hrZone2Sec = this.hrZone2Time,
        hrZone3Sec = this.hrZone3Time,
        hrZone4Sec = this.hrZone4Time,
        hrZone5Sec = this.hrZone5Time,
        hrZone6Sec = this.hrZone6Time,
        hrZone7Sec = this.hrZone7Time,
        averageWatts = this.averageWatts,
        weightedAverageWatts = this.weightedAverageWatts,
        maxWatts = this.maxWatts,
        deviceWatts = this.deviceWatts,
        npWatts = this.npWatts,
        intensityFactor = this.intensityFactor,
        variabilityIndex = this.variabilityIndex,
        bikeTss = this.bikeTss,
        efficiencyFactor = this.efficiencyFactor,
        aerobicDecoupling = this.aerobicDecoupling,
        powerZone1Sec = if (this.powerZone1Time > 0) this.powerZone1Time else local.powerZone1Sec,
        powerZone2Sec = if (this.powerZone2Time > 0) this.powerZone2Time else local.powerZone2Sec,
        powerZone3Sec = if (this.powerZone3Time > 0) this.powerZone3Time else local.powerZone3Sec,
        powerZone4Sec = if (this.powerZone4Time > 0) this.powerZone4Time else local.powerZone4Sec,
        powerZone5Sec = if (this.powerZone5Time > 0) this.powerZone5Time else local.powerZone5Sec,
        powerZone6Sec = if (this.powerZone6Time > 0) this.powerZone6Time else local.powerZone6Sec,
        powerZone7Sec = if (this.powerZone7Time > 0) this.powerZone7Time else local.powerZone7Sec,
    )
}

/**
 * Apply a server user onto the local profile row. The email resolution order
 * is: the signed-in account's email (from the auth session — authoritative),
 * then the email the server profile carries, then whatever the profile
 * already had. This keeps the seeded demo address from surviving a login
 * when the server profile omits the email field.
 */
fun UserDto.applyTo(profile: ProfileEntity, accountEmail: String? = null): ProfileEntity {
    val resolvedEmail = accountEmail?.takeIf { it.isNotBlank() }
        ?: this.email?.takeIf { it.isNotBlank() }
        ?: profile.email
    return profile.copy(
        name = this.name?.takeIf { it.isNotBlank() } ?: profile.name,
        email = resolvedEmail,
        sex = this.sex?.uppercase()?.takeIf { it in listOf("MALE", "FEMALE", "OTHER") } ?: profile.sex,
        birthYear = Api.parseInstant(this.birthDate)?.let {
            Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).year
        } ?: profile.birthYear,
        weightKg = this.weight ?: profile.weightKg,
        heightCm = this.height ?: profile.heightCm,
        hrMax = this.hrMax ?: profile.hrMax,
        hrRest = this.hrRest ?: profile.hrRest,
        hrZone1Max = this.hrZone1Max ?: profile.hrZone1Max,
        hrZone2Max = this.hrZone2Max ?: profile.hrZone2Max,
        hrZone3Max = this.hrZone3Max ?: profile.hrZone3Max,
        hrZone4Max = this.hrZone4Max ?: profile.hrZone4Max,
        hrZone5Max = this.hrZone5Max ?: profile.hrZone5Max,
        hrZone6Max = this.hrZone6Max ?: profile.hrZone6Max,
        hrZonesAuto = if (listOf(hrZone1Max, hrZone2Max, hrZone3Max, hrZone4Max, hrZone5Max, hrZone6Max).any { it != null }) false else profile.hrZonesAuto,
        thresholdHr = this.thresholdHeartRate ?: profile.thresholdHr,
        thresholdPaceSecPerKm = this.thresholdPace ?: profile.thresholdPaceSecPerKm,
        vdotCorrection = this.vdotCorrectionFactor ?: profile.vdotCorrection,
        // Servers supporting VDOT preferences return the mode even when the value was cleared.
        manualVdot = when {
            manualVdot != null -> manualVdot.takeIf { it in 20.0..85.0 } ?: profile.manualVdot
            autoEstimateVdot != null -> null
            else -> profile.manualVdot
        },
        autoEstimateVdot = autoEstimateVdot ?: profile.autoEstimateVdot,
        effectiveVo2maxCorrection = this.effectiveVo2maxCorrectionFactor ?: profile.effectiveVo2maxCorrection,
        dirty = false,
    )
}

fun ProfileEntity.toUpdateRequest(
    ftpWatts: Int? = null,
    autoEstimateFtp: Boolean? = null,
    includeCrossTraining: Boolean? = null,
): UpdateProfileRequest {
    // Birth date is a plain date, not a wall-clock moment: anchor it to UTC so
    // the server receives 1995-01-01 regardless of device timezone.
    val birthInstant = java.time.LocalDate.of(birthYear, 1, 1)
        .atStartOfDay(java.time.ZoneOffset.UTC).toInstant().toEpochMilli()
    return UpdateProfileRequest(
        name = name,
        sex = sex,
        birthDate = Api.formatUtcDate(birthInstant),
        hrMax = hrMax,
        hrRest = hrRest,
        weight = weightKg,
        height = heightCm,
        vdotCorrectionFactor = vdotCorrection,
        manualVdot = manualVdot,
        autoEstimateVdot = autoEstimateVdot,
        effectiveVo2maxCorrectionFactor = effectiveVo2maxCorrection,
        includeCrossTraining = includeCrossTraining,
        ftpWatts = ftpWatts,
        autoEstimateFtp = autoEstimateFtp,
    )
}
